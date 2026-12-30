use super::*;
use serde_json::{json, Value};
use std::fs as disk;
use std::io::{self, Write};

const PUBLISHER: &str = "visco-publisher.json";

#[derive(Serialize, Deserialize, Clone)]
struct Publisher {
    path: PathBuf,
    fingerprint: String,
    hash: String,
}

pub(super) fn linked(meta: &disk::Metadata) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        if meta.file_attributes() & 0x400 != 0 {
            return true;
        }
    }
    meta.is_symlink()
}

fn collect(root: &Path, rel: &Path, files: &mut Vec<String>) -> io::Result<()> {
    let path = root.join(rel);
    let meta = match disk::symlink_metadata(&path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        other => other?,
    };
    if linked(&meta) {
        return Ok(());
    }
    let key = rel_path_key(rel);
    safe_relative_path(&key).map_err(io::Error::other)?;
    if meta.is_dir() {
        for entry in disk::read_dir(path)? {
            let name = entry?.file_name();
            let lower = name.to_string_lossy().to_lowercase();
            if lower.starts_with('.')
                || lower.ends_with(".tmp")
                || lower.ends_with(".log")
                || lower.contains("token")
                || lower.contains("password")
                || lower.contains("account")
            {
                continue;
            }
            collect(root, &rel.join(name), files)?;
        }
    } else if meta.is_file() {
        if files.len() >= MAX_EXPORT_FILES {
            return Err(io::Error::other("Demasiados archivos"));
        }
        files.push(key);
    }
    Ok(())
}

fn dependencies(inst: &Instance) -> io::Result<Value> {
    let mut deps = json!({"minecraft": inst.version});
    let key = match inst.loader {
        ModLoader::Vanilla => return Ok(deps),
        ModLoader::Fabric => "fabric-loader",
        ModLoader::Quilt => "quilt-loader",
        ModLoader::Forge => "forge",
        ModLoader::NeoForge => "neoforge",
    };
    deps[key] = json!(inst
        .loader_version
        .as_deref()
        .and_then(normalize_loader_dep_value)
        .ok_or_else(|| io::Error::other("Instala primero el cargador de mods."))?);
    Ok(deps)
}

fn export(
    root: &Path,
    inst: &Instance,
    dest: &Path,
    mr: bool,
    previous: Option<&Publisher>,
) -> io::Result<Publisher> {
    let ext = if mr { "mrpack" } else { "zip" };
    if !dest.is_absolute()
        || !dest
            .extension()
            .is_some_and(|s| s.eq_ignore_ascii_case(ext))
        || dest
            .parent()
            .ok_or_else(|| io::Error::other("Ruta inválida"))?
            .canonicalize()?
            .starts_with(root.canonicalize()?)
    {
        return Err(io::Error::other(format!(
            "Guarda el .{ext} fuera de la instancia."
        )));
    }
    let deps = dependencies(inst)?;
    let mut files = Vec::new();
    for dir in EXPORT_TOP_LEVEL_DIRS {
        collect(root, Path::new(dir), &mut files)?;
    }
    files.sort();
    let mut digest = Sha256::new();
    digest.update(json!([inst.name, deps]).to_string());
    let mut total = 0u64;
    for file in &files {
        let meta = disk::metadata(root.join(file))?;
        total = total.saturating_add(meta.len());
        if total > MAX_EXPORT_BYTES
            || mr && (total > MAX_OVERRIDES_BYTES || meta.len() > MAX_FILE_BYTES as u64)
        {
            return Err(io::Error::other(
                "El contenido supera el límite del formato.",
            ));
        }
        digest.update(format!("{file}:{}:{:?}\n", meta.len(), meta.modified()?));
    }
    let fingerprint = hex::encode(digest.finalize());
    if let Some(old) = previous {
        if old.fingerprint == fingerprint {
            return Ok(old.clone());
        }
        if file_hash(dest)? != old.hash {
            return Err(io::Error::other(
                "El archivo compartido cambió externamente. Vuelve a compartirlo.",
            ));
        }
    }
    let tmp = dest.with_extension(format!("{}.tmp", Uuid::new_v4()));
    let result = (|| -> io::Result<Publisher> {
        let mut zip = zip::ZipWriter::new(disk::File::create_new(&tmp)?);
        let opts = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        zip.start_file(
            if mr {
                "modrinth.index.json"
            } else {
                "viscosquad-modpack.json"
            },
            opts,
        )?;
        zip.write_all(
            json!({"formatVersion":1,"game":"minecraft","name":inst.name,
            "versionId": &fingerprint[..16], "dependencies":deps,"files":[]})
            .to_string()
            .as_bytes(),
        )?;
        for file in files {
            let path = root.join(&file);
            zip.start_file(
                if mr {
                    format!("overrides/{file}")
                } else {
                    file
                },
                opts,
            )?;
            io::copy(&mut disk::File::open(path)?, &mut zip)?;
        }
        let out = zip.finish()?;
        out.sync_all()?;
        if mr && out.metadata()?.len() > MAX_FILE_BYTES as u64 {
            return Err(io::Error::other("El .mrpack supera 512 MB. Usa ZIP."));
        }
        drop(out);
        let hash = file_hash(&tmp)?;
        disk::rename(&tmp, dest)?;
        Ok(Publisher {
            path: dest.to_owned(),
            fingerprint,
            hash,
        })
    })();
    if result.is_err() {
        let _ = disk::remove_file(tmp);
    }
    result
}

pub(super) fn file_hash(path: &Path) -> io::Result<String> {
    let mut h = Sha256::new();
    io::copy(&mut disk::File::open(path)?, &mut h)?;
    Ok(hex::encode(h.finalize()))
}

// Move only pack-owned files. Keep originals until both metadata files commit.
fn commit(root: &Path, stage: &Path, old: &[String], new: &[String]) -> io::Result<()> {
    commit_files(root,stage,old,new,&[TRACKING_FILE_NAME, "orbit-modpack.json"])
}

/// Actualiza una instancia que sigue un manifiesto EMSP: el manifiesto puede
/// incluir archivos fuera de las carpetas típicas de exportación (options.txt,
/// resourcepacks, etc.), así que se permiten todas las rutas seguras excepto
/// los metadatos internos reservados del launcher.
pub(super) fn commit_any(root: &Path, stage: &Path, old: &[String], new: &[String]) -> io::Result<()> {
    commit_paths(
        root,
        stage,
        old,
        new,
        &[TRACKING_FILE_NAME, "orbit-modpack.json"],
        false,
    )
}

pub(super) fn commit_files(root: &Path, stage: &Path, old: &[String], new: &[String], metadata:&[&str]) -> io::Result<()> {
    commit_paths(root, stage, old, new, metadata, true)
}

fn commit_paths(
    root: &Path,
    stage: &Path,
    old: &[String],
    new: &[String],
    metadata: &[&str],
    restrict_export_dirs: bool,
) -> io::Result<()> {
    let backup = stage.with_extension("backup");
    disk::create_dir(&backup)?;
    let mut moved = Vec::new();
    let mut installed = Vec::new();
    let result = (|| -> io::Result<()> {
        let mut paths = HashMap::new();
        let owned: HashSet<_> = old.iter().map(|s| s.to_lowercase()).collect();
        for (list, incoming) in [(old, false), (new, true)] {
            for name in list {
                let rel = safe_relative_path(name).map_err(io::Error::other)?;
                if restrict_export_dirs
                    && !EXPORT_TOP_LEVEL_DIRS.iter().any(|d| rel.starts_with(d))
                {
                    continue;
                }
                if !restrict_export_dirs && is_reserved_instance_path(&rel) {
                    continue;
                }
                paths.insert(name.to_lowercase(), (rel, incoming));
            }
        }
        for &name in metadata {
            paths.insert(name.into(), (PathBuf::from(name), true));
        }
        for (key, (rel, incoming)) in paths {
            let target = root.join(&rel);
            for parent in target.ancestors().take_while(|p| *p != root) {
                if disk::symlink_metadata(parent).is_ok_and(|m| linked(&m)) {
                    return Err(io::Error::other("Enlace de archivo no permitido"));
                }
            }
            if target.try_exists()? {
                if !target.is_file() || (!is_reserved_instance_path(&rel) && !owned.contains(&key))
                {
                    return Err(io::Error::other(format!(
                        "Conflicto con archivo local: {key}"
                    )));
                }
                let saved = backup.join(moved.len().to_string());
                disk::rename(&target, &saved)?;
                moved.push((saved, target.clone()));
            }
            if incoming {
                disk::create_dir_all(target.parent().unwrap())?;
                disk::rename(stage.join(&rel), &target)?;
                installed.push(target);
            }
        }
        Ok(())
    })();
    if result.is_err() {
        for path in installed {
            let _ = disk::remove_file(path);
        }
        for (saved, target) in moved {
            disk::rename(saved, target)?;
        }
    }
    let _ = disk::remove_dir_all(backup);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn share_and_update() -> io::Result<()> {
        let base = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let owner = base.join("owner");
        let friend = base.join("friend");
        let stage = base.join("stage");
        disk::create_dir_all(owner.join("mods"))?;
        disk::create_dir_all(owner.join("saves"))?;
        disk::write(owner.join("saves/world"), "private")?;
        disk::write(owner.join("mods/old.jar"), "old")?;
        let inst: Instance = serde_json::from_value(json!({
            "id":"test","name":"Demo","version":"1.20.1","loader":"Fabric",
            "loaderVersion":"0.16.1","icon":"x","installed":true,"createdAt":0
        }))?;
        let dest = base.join("test.mrpack");
        let initial = export(&owner, &inst, &dest, true, None)?;
        let bytes = disk::read(&dest)?;
        let index = read_mrpack_index(&bytes).unwrap();
        assert_eq!(index.dependencies["fabric-loader"], "0.16.1");
        let old = extract_mrpack_overrides_to_dir(&bytes, &friend).unwrap();
        assert_eq!(old, ["mods/old.jar"]);
        disk::write(friend.join("mods/local.jar"), "local")?;
        disk::remove_file(owner.join("mods/old.jar"))?;
        disk::write(owner.join("mods/new.jar"), "new")?;
        let next = export(&owner, &inst, &dest, true, Some(&initial))?;
        assert_ne!(initial.hash, next.hash);
        let new = extract_mrpack_overrides_to_dir(&disk::read(&dest)?, &stage).unwrap();
        for name in [TRACKING_FILE_NAME, "orbit-modpack.json"] {
            disk::write(stage.join(name), "{}")?;
        }
        commit(&friend, &stage, &old, &new)?;
        assert!(!friend.join("mods/old.jar").exists());
        assert_eq!(disk::read_to_string(friend.join("mods/new.jar"))?, "new");
        assert_eq!(
            disk::read_to_string(friend.join("mods/local.jar"))?,
            "local"
        );
        let zip = base.join("test.zip");
        export(&owner, &inst, &zip, false, None)?;
        let mut archive = zip::ZipArchive::new(disk::File::open(zip)?)?;
        assert!(archive.by_name("mods/new.jar").is_ok());
        assert!(archive.by_name("saves/world").is_err());
        drop(archive);
        disk::remove_dir_all(base)
    }
    #[test]
    fn rollback_on_missing_file() -> io::Result<()> {
        let base = std::env::temp_dir().join(Uuid::new_v4().to_string());
        let root = base.join("instance");
        let stage = base.join("stage");
        disk::create_dir_all(root.join("mods"))?;
        disk::create_dir_all(&stage)?;
        disk::write(root.join("mods/a.jar"), "original")?;
        let managed = ["mods/a.jar".to_string()];
        assert!(commit(&root, &stage, &managed, &managed).is_err());
        assert_eq!(disk::read_to_string(root.join("mods/a.jar"))?, "original");
        disk::remove_dir_all(base)
    }
}

async fn sync(
    app: &AppHandle,
    dir: &Path,
    inst: &Instance,
    mut info: ModpackTrackingInfo,
    manual: bool,
) -> Result<bool, String> {
    if info.source == "emsp" {
        return emsp::sync_emsp(app, dir, inst, info, manual).await;
    }
    let client = hardened_http_client(120)?;
    let bytes = if let Some(path) = info.source_path.as_ref() {
        let meta = fs::metadata(path)
            .await
            .map_err(|e| format!("{path}: {e}"))?;
        if !meta.is_file() || meta.len() > MAX_FILE_BYTES as u64 {
            return Err("Archivo inválido o mayor a 512 MB".into());
        }
        if !manual
            && meta.len() == info.source_size
            && file_modified_ms(&meta) == info.source_modified_ms
        {
            return Ok(false);
        }
        let bytes = fs::read(path).await.map_err(|e| e.to_string())?;
        let hash = sha256_hex(&bytes);
        if info.source_hash.as_ref() == Some(&hash) {
            return Ok(false);
        }
        info.source_hash = Some(hash);
        info.source_size = meta.len();
        info.source_modified_ms = file_modified_ms(&meta);
        bytes
    } else {
        let pid = validate_modrinth_id(info.project_id.as_deref().ok_or("Falta el proyecto")?)?;
        let versions: Vec<ModrinthVersion> =
            fetch_modrinth_json(&client, &format!("{MODRINTH_API}/project/{pid}/version")).await?;
        let current = versions
            .iter()
            .find(|v| Some(&v.id) == info.version_id.as_ref())
            .ok_or("Versión retirada de Modrinth")?;
        let Some(next) = versions
            .iter()
            .filter(|v| {
                v.project_id == pid
                    && v.date_published > current.date_published
                    && v.version_type == "release"
                    && v.game_versions.contains(&inst.version)
            })
            .max_by_key(|v| &v.date_published)
        else {
            return Ok(false);
        };
        info.version_id = Some(next.id.clone());
        info.version_name = Some(next.name.clone());
        info.version_number = Some(next.version_number.clone());
        download_modrinth_artifact(&client, next, ".mrpack")
            .await?
            .1
    };
    let index = read_mrpack_index(&bytes)?;
    if index.game != "minecraft"
        || index.format_version != 1
        || index.files.len() > MAX_FILES_PER_INSTALL
    {
        return Err("Formato incompatible".into());
    }
    let (loader, version) = index
        .dependencies
        .iter()
        .find_map(|(k, v)| parse_loader_slug(k).map(|l| (l, normalize_loader_dep_value(v))))
        .unwrap_or((ModLoader::Vanilla, None));
    validate_loader_dep_value(&version)?;
    if index.dependencies.get("minecraft") != Some(&inst.version)
        || loader != inst.loader
        || version.is_some() && version != inst.loader_version
    {
        return Err(
            "Cambió Minecraft o el cargador. Importa la nueva versión en otra instancia.".into(),
        );
    }
    let stage = dir
        .parent()
        .unwrap()
        .join(format!("sync-{}", Uuid::new_v4()));
    fs::create_dir(&stage).await.map_err(|e| e.to_string())?;
    emit_modpack_progress(
        app,
        &inst.id,
        "installing",
        "Actualizando modpack",
        2,
        "",
        None,
    );
    let work = async {
        let files =
            unpack_client(app, inst, &client, &index, Arc::new(bytes), stage.clone()).await?;
        let old = std::mem::replace(&mut info.managed_files, files);
        info.last_updated_at = Some(Utc::now().timestamp_millis());
        info.last_checked_at = info.last_updated_at;
        write_instance_tracking(&stage, &info).await?;
        atomic_write_bytes(
            &stage.join("orbit-modpack.json"),
            json!({"dependencies":index.dependencies,
            "projectId":info.project_id,"versionId":info.version_id})
            .to_string()
            .as_bytes(),
        )
        .await?;
        let root = dir.to_owned();
        let tmp = stage.clone();
        tokio::task::spawn_blocking(move || commit(&root, &tmp, &old, &info.managed_files))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())?;
        Ok::<_, String>(true)
    }
    .await;
    let _ = fs::remove_dir_all(stage).await;
    emit_modpack_progress(app, &inst.id, "installed", "Modpack", 100, "", None);
    work
}

#[tauri::command]
pub async fn pack_action(
    app: AppHandle,
    instance_id: String,
    action: String,
    destination: Option<String>,
) -> Result<Value, String> {
    let (id, dir) = require_existing_instance_dir(&app, &instance_id).await?;
    let state = app.state::<ContentState>();
    let mut active = state.active_installs.lock().await;
    let tracking = read_instance_tracking(&dir, &id).await;
    let community = viscoland::read_link(&dir,&id).await?;
    if let Some(link)=&community {
        if action=="status" {return Ok(link.status());}
        if action=="tick" && !link.auto {return Ok(Value::Null);}
        if action=="publish" {return Err("Viscoland ya tiene un canal de publicación".into());}
    }
    let publisher = fs::read(dir.join(PUBLISHER))
        .await
        .ok()
        .and_then(|b| serde_json::from_slice::<Publisher>(&b).ok());
    if action == "status" {
        return Ok(
            json!({"source":tracking.as_ref().map(|t| match t.source.as_str() {
                "emsp" => format!("EMSP · {}", t.source_url.as_deref().unwrap_or("")),
                _ => t.source_path.clone().unwrap_or_else(|| "Modrinth".to_string()),
            }),
            "auto":tracking.as_ref().is_some_and(|t|t.auto_update),"publisher":publisher.map(|p|p.path),
            "updated":tracking.and_then(|t|t.last_updated_at)}),
        );
    }
    if community.is_none() && action == "tick" && publisher.is_none() && !tracking.as_ref().is_some_and(|t| t.auto_update)
    {
        return Ok(Value::Null);
    }
    if !active.insert(id.clone()) {
        return Err("Instancia ocupada".into());
    }
    drop(active);
    let result = async {
        if (community.is_some() || action=="viscoland") && !matches!(action.as_str(),"zip"|"mrpack") {
            if tracking.is_some() || publisher.is_some(){return Err("La instancia ya sigue otro modpack".into());}
            let inst=instances::read_instance_file(&dir).await?;
            if app.state::<LauncherState>().running.lock().await.contains_key(&id) {
                return Err("Instancia ocupada".into());
            }
            return viscoland::run(&dir,&inst,community,&action).await.map(Value::Bool);
        }
        match action.as_str() {
            "unlink" | "stop" => {
                fs::remove_file(dir.join(if action == "stop" {
                    PUBLISHER
                } else {
                    TRACKING_FILE_NAME
                }))
                .await
                .map_err(|e| e.to_string())?;
                return Ok(Value::Null);
            }
            "toggle" => {
                let mut info = tracking.ok_or("Sin seguimiento")?;
                info.auto_update = !info.auto_update;
                write_instance_tracking(&dir, &info).await?;
                return Ok(Value::Null);
            }
            _ => {}
        }
        if app
            .state::<LauncherState>()
            .running
            .lock()
            .await
            .contains_key(&id)
        {
            return Err("Detén Minecraft primero".into());
        }
        let inst = instances::read_instance_file(&dir).await?;
        if action == "sync" || action == "tick" && publisher.is_none() {
            return sync(
                &app,
                &dir,
                &inst,
                tracking.ok_or("Sin seguimiento")?,
                action == "sync",
            )
            .await
            .map(Value::Bool);
        }
        let mr = action != "zip";
        let previous = if action == "tick" {
            publisher.clone()
        } else {
            None
        };
        let dest = match &previous {
            Some(p) => p.path.clone(),
            None => PathBuf::from(destination.ok_or("Selecciona un destino")?),
        };
        if action == "publish" && tracking.is_some() {
            return Err("Desvincula esta instancia antes de publicar automáticamente".into());
        }
        let root = dir.clone();
        let saved =
            tokio::task::spawn_blocking(move || export(&root, &inst, &dest, mr, previous.as_ref()))
                .await
                .map_err(|e| e.to_string())?
                .map_err(|e| e.to_string())?;
        if action == "tick" && publisher.as_ref().is_some_and(|p| p.hash == saved.hash) {
            return Ok(Value::Null);
        }
        if action == "publish" || publisher.is_some_and(|p| p.path == saved.path) {
            atomic_write_bytes(
                &dir.join(PUBLISHER),
                &serde_json::to_vec(&saved).map_err(|e| e.to_string())?,
            )
            .await?;
        }
        Ok(Value::Bool(true))
    }
    .await;
    state.active_installs.lock().await.remove(&id);
    if matches!(result, Ok(Value::Bool(true))) {
        let _ = app.emit("instances-changed", ());
    }
    result
}

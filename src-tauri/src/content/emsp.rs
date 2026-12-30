use super::*;
use futures_util::future::join_all;
use serde_json::Value;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use tokio::sync::Semaphore;

const EMSP_PREFIX: &str = "EMSP:";
const EMSP_MANIFEST_HOST: &str = "raw.githubusercontent.com";
const EMSP_REPO_NAME: &str = "emsp-instancias";

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct EmspLink {
    pub owner: String,
    pub slug: String,
    pub manifest_url: String,
}

/// Acepta enlaces `EMSP:<usuario-github>/<slug>` (sin distinguir mayúsculas en
/// el prefijo) y construye la URL del manifiesto publicado en
/// `raw.githubusercontent.com/<usuario>/emsp-instancias/HEAD/<slug>.json`.
pub(super) fn parse_emsp_link(raw: &str) -> Result<EmspLink, String> {
    let invalid = || "Enlace EMSP inválido. Usa el formato EMSP:usuario/modpack.".to_string();
    let trimmed = raw.trim();
    let Some(prefix) = trimmed.get(..EMSP_PREFIX.len()) else {
        return Err(invalid());
    };
    if !prefix.eq_ignore_ascii_case(EMSP_PREFIX) {
        return Err(invalid());
    }
    let rest = trimmed
        .get(EMSP_PREFIX.len()..)
        .unwrap_or_default()
        .trim();
    let mut parts = rest.split('/');
    let owner = parts.next().unwrap_or_default().trim();
    let slug = parts.next().unwrap_or_default().trim();
    if parts.next().is_some() || !valid_github_owner(owner) || !valid_emsp_slug(slug) {
        return Err(invalid());
    }
    Ok(EmspLink {
        owner: owner.to_string(),
        slug: slug.to_string(),
        manifest_url: format!(
            "https://{EMSP_MANIFEST_HOST}/{owner}/{EMSP_REPO_NAME}/HEAD/{slug}.json"
        ),
    })
}

fn valid_github_owner(value: &str) -> bool {
    let len = value.len();
    (1..=39).contains(&len)
        && !value.starts_with('-')
        && !value.ends_with('-')
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

fn valid_emsp_slug(value: &str) -> bool {
    let len = value.len();
    (1..=100).contains(&len)
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_'))
}

#[derive(Debug, Clone, Deserialize)]
struct EmspManifest {
    #[serde(default)]
    format: Option<u32>,
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    version: Option<Value>,
    #[serde(default)]
    minecraft: Option<String>,
    #[serde(default)]
    loader: Option<EmspLoader>,
    #[serde(default)]
    update_url: Option<String>,
    #[serde(default)]
    files: Vec<EmspFile>,
}

#[derive(Debug, Clone, Deserialize)]
struct EmspLoader {
    #[serde(rename = "type", default)]
    kind: Option<String>,
    #[serde(default)]
    version: Option<Value>,
}

#[derive(Debug, Clone, Deserialize)]
struct EmspFile {
    path: String,
    #[serde(default)]
    url: Option<String>,
    #[serde(default)]
    sha1: Option<String>,
    #[serde(default)]
    sha512: Option<String>,
    #[serde(default)]
    size: Option<u64>,
    #[serde(default)]
    source: Option<EmspFileSource>,
    #[serde(default)]
    side: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
struct EmspFileSource {
    #[serde(rename = "type", default)]
    kind: Option<String>,
    #[serde(default)]
    project_id: Option<String>,
    #[serde(default)]
    version_id: Option<String>,
}

#[derive(Debug, Clone)]
pub(super) struct EmspClientFile {
    pub rel_key: String,
    pub rel_path: PathBuf,
    pub url: String,
    pub hash: String,
    pub algorithm: &'static str,
    pub size: Option<u64>,
}

#[derive(Debug, Clone)]
pub(super) struct EmspPlan {
    pub pack_id: Option<String>,
    pub name: String,
    pub version: Option<String>,
    pub mc_version: String,
    pub loader: ModLoader,
    pub loader_version: Option<String>,
    /// URL del manifiesto que se consulta para futuras actualizaciones.
    pub manifest_url: String,
    pub files: Vec<EmspClientFile>,
}

fn value_to_label(value: &Value) -> Option<String> {
    match value {
        Value::String(text) => {
            let trimmed = text.trim();
            (!trimmed.is_empty()).then(|| trimmed.to_string())
        }
        Value::Number(number) => Some(number.to_string()),
        _ => None,
    }
}

fn is_trusted_emsp_manifest_url(raw: &str) -> bool {
    validate_public_https_url(raw)
        .ok()
        .and_then(|url| {
            url.host_str()
                .map(|host| host.eq_ignore_ascii_case(EMSP_MANIFEST_HOST))
        })
        .unwrap_or(false)
}

fn encode_url_path_segment(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for byte in raw.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'.' | b'_' | b'~') {
            out.push(byte as char);
        } else {
            out.push_str(&format!("%{byte:02X}"));
        }
    }
    out
}

fn pick_emsp_download_url(file: &EmspFile, rel_path: &Path) -> Result<String, String> {
    if let Some(raw) = file
        .url
        .as_deref()
        .map(str::trim)
        .filter(|url| !url.is_empty())
    {
        if let Ok(parsed) = validate_public_https_url(raw) {
            return Ok(parsed.to_string());
        }
    }
    let source = file.source.as_ref();
    if source
        .and_then(|src| src.kind.as_deref())
        .is_some_and(|kind| kind.eq_ignore_ascii_case("modrinth"))
    {
        if let Some(src) = source {
            if let (Some(project_id), Some(version_id)) =
                (src.project_id.as_deref(), src.version_id.as_deref())
            {
                let project_id = validate_modrinth_id(project_id.trim())?;
                let version_id = validate_modrinth_id(version_id.trim())?;
                let filename = rel_path
                    .file_name()
                    .and_then(|name| name.to_str())
                    .ok_or_else(|| "Ruta de archivo EMSP inválida.".to_string())?;
                let url = format!(
                    "https://cdn.modrinth.com/data/{project_id}/versions/{version_id}/{}",
                    encode_url_path_segment(filename)
                );
                let parsed = validate_public_https_url(&url)?;
                return Ok(parsed.to_string());
            }
        }
    }
    Err(format!(
        "Archivo del manifiesto EMSP sin URL de descarga HTTPS pública válida: {}",
        rel_path.display()
    ))
}

fn build_emsp_plan(
    manifest: EmspManifest,
    canonical_url: &str,
    fallback_name: &str,
) -> Result<EmspPlan, String> {
    if manifest.format != Some(1) {
        return Err("El manifiesto EMSP tiene un formato no compatible.".to_string());
    }
    let name = manifest
        .name
        .as_deref()
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .unwrap_or(fallback_name)
        .to_string();
    if name.is_empty() {
        return Err("El manifiesto EMSP no tiene nombre.".to_string());
    }
    let version = manifest
        .version
        .as_ref()
        .and_then(value_to_label)
        .map(|value| value.chars().take(80).collect::<String>());
    let mc_version = manifest
        .minecraft
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .ok_or_else(|| "El manifiesto EMSP no especifica la versión de Minecraft.".to_string())?
        .to_string();
    validate_mc_version(&mc_version)?;

    let loader_raw = manifest
        .loader
        .as_ref()
        .ok_or_else(|| "El manifiesto EMSP no especifica el cargador de mods.".to_string())?;
    let loader_type = loader_raw.kind.as_deref().map(str::trim).unwrap_or("");
    if loader_type.is_empty() {
        return Err("El manifiesto EMSP no especifica el cargador de mods.".to_string());
    }
    let loader = parse_loader_slug(loader_type)
        .ok_or_else(|| format!("Cargador de mods no compatible en el manifiesto EMSP: {loader_type}"))?;
    let loader_version = if loader == ModLoader::Vanilla {
        None
    } else {
        let normalized = loader_raw
            .version
            .as_ref()
            .and_then(value_to_label)
            .as_deref()
            .and_then(normalize_loader_dep_value);
        if normalized.is_none() {
            return Err(
                "El manifiesto EMSP no especifica una versión de cargador válida.".to_string(),
            );
        }
        validate_loader_dep_value(&normalized)?;
        normalized
    };

    let manifest_url = manifest
        .update_url
        .as_deref()
        .map(str::trim)
        .filter(|url| is_trusted_emsp_manifest_url(url))
        .unwrap_or(canonical_url)
        .to_string();

    if manifest.files.len() > MAX_FILES_PER_INSTALL {
        return Err("El manifiesto EMSP supera el límite de archivos permitido.".to_string());
    }

    let mut files = Vec::with_capacity(manifest.files.len());
    let mut seen = HashSet::new();
    for file in manifest.files {
        // Solo se omite lo marcado explícitamente como exclusivo de servidor.
        let side = file
            .side
            .as_deref()
            .map(str::trim)
            .unwrap_or("both")
            .to_ascii_lowercase();
        match side.as_str() {
            "server" => continue,
            "" | "both" | "client" => {}
            other => {
                return Err(format!(
                    "Lado de archivo no compatible en el manifiesto EMSP: {other}"
                ))
            }
        }
        let normalized_path = file.path.replace('\\', "/");
        let rel_path = safe_relative_path(&normalized_path)
            .map_err(|e| format!("Ruta inválida en el manifiesto EMSP: {e}"))?;
        if is_reserved_instance_path(&rel_path) {
            continue;
        }
        let rel_key = rel_path_key(&rel_path);
        if !seen.insert(rel_key.to_lowercase()) {
            return Err(format!(
                "El manifiesto EMSP contiene una ruta duplicada: {rel_key}"
            ));
        }
        let url = pick_emsp_download_url(&file, &rel_path)?;
        let (hash, algorithm) = if let Some(sha512) = file
            .sha512
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            if !crate::security::is_valid_hex(sha512, 128) {
                return Err(format!("Hash SHA-512 inválido para {rel_key}"));
            }
            (sha512.to_ascii_lowercase(), "sha512")
        } else if let Some(sha1) = file
            .sha1
            .as_deref()
            .map(str::trim)
            .filter(|value| !value.is_empty())
        {
            if !crate::security::is_valid_hex(sha1, 40) {
                return Err(format!("Hash SHA-1 inválido para {rel_key}"));
            }
            (sha1.to_ascii_lowercase(), "sha1")
        } else {
            return Err(format!(
                "Archivo del manifiesto EMSP sin hash verificable: {rel_key}"
            ));
        };
        if let Some(size) = file.size {
            if size > MAX_FILE_BYTES as u64 {
                return Err(format!(
                    "Archivo del manifiesto EMSP demasiado grande: {rel_key}"
                ));
            }
        }
        files.push(EmspClientFile {
            rel_key,
            rel_path,
            url,
            hash,
            algorithm,
            size: file.size,
        });
    }

    Ok(EmspPlan {
        pack_id: manifest
            .id
            .as_deref()
            .map(str::trim)
            .filter(|id| !id.is_empty())
            .map(|id| id.chars().take(160).collect()),
        name,
        version,
        mc_version,
        loader,
        loader_version,
        manifest_url,
        files,
    })
}

fn emsp_loader_dependency_key(loader: ModLoader) -> Option<&'static str> {
    match loader {
        ModLoader::Vanilla => None,
        ModLoader::Fabric => Some("fabric-loader"),
        ModLoader::Quilt => Some("quilt-loader"),
        ModLoader::Forge => Some("forge"),
        ModLoader::NeoForge => Some("neoforge"),
    }
}

fn emsp_dependencies_json(plan: &EmspPlan) -> Value {
    let mut deps = serde_json::Map::new();
    deps.insert(
        "minecraft".to_string(),
        Value::String(plan.mc_version.clone()),
    );
    if let (Some(key), Some(version)) = (
        emsp_loader_dependency_key(plan.loader),
        plan.loader_version.as_ref(),
    ) {
        deps.insert(key.to_string(), Value::String(version.clone()));
    }
    Value::Object(deps)
}

fn emsp_modpack_meta(plan: &EmspPlan) -> Vec<u8> {
    serde_json::json!({
        "projectId": Value::Null,
        "versionId": Value::Null,
        "emspId": &plan.pack_id,
        "emspVersion": &plan.version,
        "dependencies": emsp_dependencies_json(plan),
    })
    .to_string()
    .into_bytes()
}

async fn fetch_emsp_manifest(
    client: &reqwest::Client,
    manifest_url: &str,
) -> Result<(Vec<u8>, EmspManifest), String> {
    let bytes = fetch_bytes_public_https(client, manifest_url, MAX_JSON_BYTES)
        .await
        .map_err(|e| format!("No se pudo descargar el manifiesto EMSP: {e}"))?;
    let manifest: EmspManifest = serde_json::from_slice(&bytes)
        .map_err(|e| format!("El manifiesto EMSP no es válido: {e}"))?;
    Ok((bytes, manifest))
}

/// Descarga en paralelo todos los archivos de cliente del manifiesto EMSP,
/// verificando tamaño (si el manifiesto lo declara) y SHA-512/SHA-1.
pub(super) async fn download_emsp_files(
    app: Option<&AppHandle>,
    instance_id: &str,
    client: &reqwest::Client,
    files: &[EmspClientFile],
    dest_root: &Path,
) -> Result<Vec<String>, String> {
    let total_files = files.len();
    if total_files == 0 {
        return Ok(Vec::new());
    }
    let semaphore = Arc::new(Semaphore::new(10));
    let completed = Arc::new(AtomicUsize::new(0));
    let mut handles = Vec::with_capacity(total_files);

    for file in files {
        let file = file.clone();
        let dest_path = dest_root.join(&file.rel_path);
        let permit = semaphore
            .clone()
            .acquire_owned()
            .await
            .map_err(|e| format!("Error de concurrencia: {e}"))?;
        let client_clone = client.clone();
        let app_clone = app.cloned();
        let completed_clone = completed.clone();
        let inst_id = instance_id.to_string();

        handles.push(tokio::spawn(async move {
            let bytes = fetch_bytes_public_https(&client_clone, &file.url, MAX_FILE_BYTES)
                .await
                .map_err(|e| format!("No se pudo descargar {}: {e}", file.rel_key))?;
            if let Some(expected_size) = file.size {
                if bytes.len() as u64 != expected_size {
                    return Err(format!(
                        "{}: tamaño inesperado ({} bytes, se esperaban {}).",
                        file.rel_key,
                        bytes.len(),
                        expected_size
                    ));
                }
            }
            verify_bytes_hash(&bytes, &file.hash, file.algorithm)
                .map_err(|e| format!("{}: {e}", file.rel_key))?;
            atomic_write_bytes(&dest_path, &bytes)
                .await
                .map_err(|e| format!("Error guardando {}: {e}", file.rel_key))?;

            let done = completed_clone.fetch_add(1, Ordering::SeqCst) + 1;
            if let Some(app_handle) = app_clone.as_ref() {
                let pct = 5 + ((done as f32 / total_files.max(1) as f32) * 40.0).round() as u8;
                emit_modpack_progress(
                    app_handle,
                    &inst_id,
                    "installing",
                    &format!("Descargando archivos del modpack EMSP ({done}/{total_files})"),
                    pct.min(45),
                    &file.rel_key,
                    None,
                );
            }
            drop(permit);
            Ok::<(), String>(())
        }));
    }

    for joined in join_all(handles).await {
        joined.map_err(|e| format!("Fallo en descarga paralela del modpack EMSP: {e}"))??;
    }
    Ok(files.iter().map(|file| file.rel_key.clone()).collect())
}

/// Importa un modpack desde un enlace `EMSP:usuario/slug`: descarga el
/// manifiesto, crea la instancia con Minecraft y cargador indicados, descarga
/// todos los archivos de cliente verificados e instala el runtime del juego.
#[tauri::command]
pub async fn import_emsp_modpack(
    app: AppHandle,
    instance_state: State<'_, InstanceState>,
    content_state: State<'_, ContentState>,
    emsp_link: String,
    java_path: Option<String>,
) -> Result<ModpackInstallResult, String> {
    let link = parse_emsp_link(&emsp_link)?;
    let client = hardened_http_client(120)?;
    let (manifest_bytes, manifest) = fetch_emsp_manifest(&client, &link.manifest_url).await?;
    let manifest_hash = sha256_hex(&manifest_bytes);
    let plan = build_emsp_plan(manifest, &link.manifest_url, &link.slug)?;

    let created = instances::create_instance_internal(
        &app,
        &instance_state,
        CreateInstancePayload {
            name: plan.name.clone(),
            icon: Some(pick_icon_for_loader(plan.loader).to_string()),
            custom_icon_path: None,
            version: plan.mc_version.clone(),
            loader: plan.loader,
            loader_version: plan.loader_version.clone(),
            memory_mb: None,
            java_path: None,
            jvm_args: None,
            performance_profile: None,
        },
    )
    .await?;

    let _ = app.emit("instances-changed", ());
    emit_modpack_progress(
        &app,
        &created.id,
        "installing",
        &format!(
            "Preparando modpack EMSP ({} {})",
            plan.loader.as_str(),
            plan.mc_version
        ),
        3,
        "manifiesto EMSP",
        None,
    );

    {
        let mut active = content_state.active_installs.lock().await;
        active.insert(created.id.clone());
    }

    let instance_dir = instances::instance_dir(&app, &created.id)?;

    let install_result: Result<usize, String> = async {
        let managed_files = download_emsp_files(
            Some(&app),
            &created.id,
            &client,
            &plan.files,
            &instance_dir,
        )
        .await?;
        let written_count = managed_files.len();
        emit_modpack_progress(
            &app,
            &created.id,
            "installing",
            "Aplicando configuración del modpack EMSP",
            47,
            "orbit-modpack.json",
            None,
        );
        atomic_write_bytes(
            &instance_dir.join("orbit-modpack.json"),
            &emsp_modpack_meta(&plan),
        )
        .await?;
        let tracking = initial_tracking(
            &created.id,
            &InitialTrackSource::Emsp {
                manifest_url: plan.manifest_url.clone(),
                manifest_hash,
                version: plan.version.clone(),
            },
            Some(plan.name.clone()),
            managed_files,
        );
        downloader::install_instance_internal(
            &app,
            &created.id,
            &plan.mc_version,
            plan.loader.as_str(),
            plan.loader_version.as_deref(),
            java_path.as_deref(),
        )
        .await?;
        write_instance_tracking(&instance_dir, &tracking).await?;
        Ok(written_count)
    }
    .await;

    content_state
        .active_installs
        .lock()
        .await
        .remove(&created.id);
    finish_install(&app, created, instance_dir, install_result).await
}

/// Sincroniza una instancia que sigue un manifiesto EMSP: si el manifiesto
/// cambió, descarga la nueva versión en staging y reemplaza solo los archivos
/// gestionados por el pack.
pub(super) async fn sync_emsp(
    app: &AppHandle,
    dir: &Path,
    inst: &Instance,
    mut info: ModpackTrackingInfo,
    _manual: bool,
) -> Result<bool, String> {
    let manifest_url = info
        .source_url
        .clone()
        .ok_or_else(|| "Falta el enlace del manifiesto EMSP.".to_string())?;
    let client = hardened_http_client(120)?;
    let (manifest_bytes, manifest) = fetch_emsp_manifest(&client, &manifest_url).await?;
    let manifest_hash = sha256_hex(&manifest_bytes);
    if info.source_hash.as_deref() == Some(manifest_hash.as_str()) {
        return Ok(false);
    }
    let plan = build_emsp_plan(manifest, &manifest_url, "EMSP")?;
    if plan.mc_version != inst.version
        || plan.loader != inst.loader
        || plan.loader_version != inst.loader_version
    {
        return Err(
            "Cambió Minecraft o el cargador. Importa el enlace EMSP actualizado en otra instancia."
                .into(),
        );
    }
    let stage = dir
        .parent()
        .ok_or_else(|| "Ruta de instancia inválida.".to_string())?
        .join(format!("emsp-sync-{}", Uuid::new_v4()));
    fs::create_dir(&stage).await.map_err(|e| e.to_string())?;
    emit_modpack_progress(
        app,
        &inst.id,
        "installing",
        "Actualizando modpack EMSP",
        2,
        "",
        None,
    );
    let work = async {
        let files =
            download_emsp_files(Some(app), &inst.id, &client, &plan.files, &stage).await?;
        let old = std::mem::replace(&mut info.managed_files, files);
        info.source_hash = Some(manifest_hash);
        info.source_url = Some(plan.manifest_url.clone());
        info.version_name = Some(plan.name.clone());
        info.version_number = plan.version.clone();
        info.last_updated_at = Some(Utc::now().timestamp_millis());
        info.last_checked_at = info.last_updated_at;
        write_instance_tracking(&stage, &info).await?;
        atomic_write_bytes(
            &stage.join("orbit-modpack.json"),
            &emsp_modpack_meta(&plan),
        )
        .await?;
        let root = dir.to_owned();
        let tmp = stage.clone();
        tokio::task::spawn_blocking(move || {
            sharing::commit_any(&root, &tmp, &old, &info.managed_files)
        })
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
        Ok::<_, String>(true)
    }
    .await;
    let _ = fs::remove_dir_all(&stage).await;
    emit_modpack_progress(app, &inst.id, "installed", "Modpack EMSP", 100, "", None);
    work
}

#[cfg(test)]
mod tests {
    use super::*;

    const CANONICAL: &str =
        "https://raw.githubusercontent.com/papelito69/emsp-instancias/HEAD/demo.json";

    fn manifest_from_value(value: Value) -> EmspManifest {
        serde_json::from_value(value).expect("manifiesto de prueba válido")
    }

    fn demo_manifest() -> Value {
        serde_json::json!({
            "format": 1,
            "id": "gh-papelito69-demo",
            "name": "Demo EMSP",
            "version": "1.2.3",
            "author": "papelito69",
            "minecraft": "1.21.1",
            "loader": {"type": "fabric", "version": "0.20.1"},
            "update_url": "https://raw.githubusercontent.com/papelito69/emsp-instancias/main/demo.json",
            "server": null,
            "files": [
                {
                    "path": "mods/a.jar",
                    "url": "https://cdn.modrinth.com/data/abcd1234/versions/efgh5678/a.jar",
                    "sha512": "a".repeat(128),
                    "sha1": "b".repeat(40),
                    "size": 123,
                    "source": {"type": "modrinth", "project_id": "abcd1234", "version_id": "efgh5678"},
                    "side": "both"
                },
                {
                    "path": "config/settings.toml",
                    "url": "https://github.com/owner/repo/releases/download/v1/settings.toml",
                    "sha1": "c".repeat(40),
                    "size": 45,
                    "source": {"type": "url"},
                    "side": "client"
                },
                {
                    "path": "mods/server-only.jar",
                    "url": "https://cdn.modrinth.com/data/abcd1234/versions/efgh5678/server.jar",
                    "sha1": "d".repeat(40),
                    "side": "server"
                },
                {
                    "path": "orbit-modpack.json",
                    "url": "http://127.0.0.1/no-permitido",
                    "sha1": "invalido",
                    "side": "both"
                }
            ]
        })
    }

    #[test]
    fn parse_link_accepts_emsp_format_and_rejects_invalid_values() {
        let link = parse_emsp_link("  EMSP:papelito69/cobblemon-definitive-jugadores-bd77a2  ")
            .unwrap();
        assert_eq!(link.owner, "papelito69");
        assert_eq!(link.slug, "cobblemon-definitive-jugadores-bd77a2");
        assert_eq!(
            link.manifest_url,
            "https://raw.githubusercontent.com/papelito69/emsp-instancias/HEAD/cobblemon-definitive-jugadores-bd77a2.json"
        );
        assert!(parse_emsp_link("emsp:Papelito69/demo_1").is_ok());

        for bad in [
            "",
            "papelito69/pack",
            "EMSP:",
            "EMSP:papelito69",
            "EMSP:papelito69/",
            "EMSP:/pack",
            "EMSP:papelito69/a/b",
            "EMSP:-bad/pack",
            "EMSP:bad-/pack",
            "EMSP:bad_user/pack",
            "EMSP:user/bad.slug",
            "EMSP:user/..",
            "EMSP:us er/pack",
            "EMSP:user/pack?x=1",
            "https://raw.githubusercontent.com/papelito69/emsp-instancias/HEAD/demo.json",
        ] {
            assert!(parse_emsp_link(bad).is_err(), "debió rechazar {bad:?}");
        }
    }

    #[test]
    fn plan_filters_server_and_reserved_and_prefers_sha512() {
        let plan = build_emsp_plan(manifest_from_value(demo_manifest()), CANONICAL, "demo").unwrap();
        assert_eq!(plan.pack_id.as_deref(), Some("gh-papelito69-demo"));
        assert_eq!(plan.name, "Demo EMSP");
        assert_eq!(plan.version.as_deref(), Some("1.2.3"));
        assert_eq!(plan.mc_version, "1.21.1");
        assert_eq!(plan.loader, ModLoader::Fabric);
        assert_eq!(plan.loader_version.as_deref(), Some("0.20.1"));
        assert_eq!(
            plan.manifest_url,
            "https://raw.githubusercontent.com/papelito69/emsp-instancias/main/demo.json"
        );
        assert_eq!(plan.files.len(), 2);

        let first = &plan.files[0];
        assert_eq!(first.rel_key, "mods/a.jar");
        assert_eq!(first.algorithm, "sha512");
        assert_eq!(first.hash, "a".repeat(128));
        assert_eq!(first.size, Some(123));
        assert_eq!(
            first.url,
            "https://cdn.modrinth.com/data/abcd1234/versions/efgh5678/a.jar"
        );

        let second = &plan.files[1];
        assert_eq!(second.rel_key, "config/settings.toml");
        assert_eq!(second.algorithm, "sha1");
        assert_eq!(second.hash, "c".repeat(40));
        assert_eq!(second.size, Some(45));
        assert_eq!(
            second.url,
            "https://github.com/owner/repo/releases/download/v1/settings.toml"
        );

        let deps = emsp_dependencies_json(&plan);
        assert_eq!(deps["minecraft"], "1.21.1");
        assert_eq!(deps["fabric-loader"], "0.20.1");
        let meta: Value = serde_json::from_slice(&emsp_modpack_meta(&plan)).unwrap();
        assert_eq!(meta["emspId"], "gh-papelito69-demo");
        assert_eq!(meta["emspVersion"], "1.2.3");
        assert_eq!(meta["projectId"], Value::Null);
    }

    #[test]
    fn plan_uses_canonical_url_when_update_url_is_untrusted() {
        let mut value = demo_manifest();
        value["update_url"] = Value::String("https://evil.example/pack.json".to_string());
        let plan = build_emsp_plan(manifest_from_value(value), CANONICAL, "demo").unwrap();
        assert_eq!(plan.manifest_url, CANONICAL);

        let mut value = demo_manifest();
        value["update_url"] = Value::String("http://raw.githubusercontent.com/x/y/z.json".to_string());
        let plan = build_emsp_plan(manifest_from_value(value), CANONICAL, "demo").unwrap();
        assert_eq!(plan.manifest_url, CANONICAL);

        let mut value = demo_manifest();
        value.as_object_mut().unwrap().remove("update_url");
        let plan = build_emsp_plan(manifest_from_value(value), CANONICAL, "demo").unwrap();
        assert_eq!(plan.manifest_url, CANONICAL);
    }

    #[test]
    fn plan_builds_modrinth_fallback_url_and_rejects_unsafe_urls() {
        let mut value = demo_manifest();
        value["files"] = serde_json::json!([
            {
                "path": "mods/My Mod+1.jar",
                "sha1": "d".repeat(40),
                "source": {"type": "modrinth", "project_id": "abcd1234", "version_id": "efgh5678"},
                "side": "both"
            }
        ]);
        let plan = build_emsp_plan(manifest_from_value(value), CANONICAL, "demo").unwrap();
        assert_eq!(
            plan.files[0].url,
            "https://cdn.modrinth.com/data/abcd1234/versions/efgh5678/My%20Mod%2B1.jar"
        );

        // Si la URL declarada no es pública pero hay fuente Modrinth válida, se usa el CDN.
        let mut value = demo_manifest();
        value["files"] = serde_json::json!([
            {
                "path": "mods/b.jar",
                "url": "http://example.org/b.jar",
                "sha1": "e".repeat(40),
                "source": {"type": "modrinth", "project_id": "abcd1234", "version_id": "efgh5678"},
                "side": "both"
            }
        ]);
        let plan = build_emsp_plan(manifest_from_value(value), CANONICAL, "demo").unwrap();
        assert_eq!(
            plan.files[0].url,
            "https://cdn.modrinth.com/data/abcd1234/versions/efgh5678/b.jar"
        );

        for bad_url in [
            "http://example.org/b.jar",
            "https://127.0.0.1/b.jar",
            "https://localhost/b.jar",
            "https://user:pass@example.org/b.jar",
            "https://example.org:8443/b.jar",
        ] {
            let mut value = demo_manifest();
            value["files"] = serde_json::json!([
                {
                    "path": "mods/b.jar",
                    "url": bad_url,
                    "sha1": "e".repeat(40),
                    "source": {"type": "url"},
                    "side": "both"
                }
            ]);
            assert!(
                build_emsp_plan(manifest_from_value(value), CANONICAL, "demo").is_err(),
                "debió rechazar URL {bad_url}"
            );
        }
    }

    #[test]
    fn plan_rejects_invalid_manifest_fields_paths_and_hashes() {
        let cases: Vec<(&str, Box<dyn Fn(&mut Value)>)> = vec![
            ("formato ausente", Box::new(|v| { v.as_object_mut().unwrap().remove("format"); })),
            ("formato 2", Box::new(|v| v["format"] = serde_json::json!(2))),
            ("sin minecraft", Box::new(|v| { v.as_object_mut().unwrap().remove("minecraft"); })),
            ("minecraft inválido", Box::new(|v| v["minecraft"] = serde_json::json!("1.21.1/../x"))),
            ("sin loader", Box::new(|v| { v.as_object_mut().unwrap().remove("loader"); })),
            ("loader desconocido", Box::new(|v| v["loader"]["type"] = serde_json::json!("liteloader"))),
            ("loader sin versión", Box::new(|v| { v["loader"].as_object_mut().unwrap().remove("version"); })),
            ("ruta traversal", Box::new(|v| v["files"][0]["path"] = serde_json::json!("../evil.jar"))),
            ("ruta absoluta", Box::new(|v| v["files"][0]["path"] = serde_json::json!("/mods/a.jar"))),
            ("ruta duplicada", Box::new(|v| v["files"][1]["path"] = serde_json::json!("mods/A.jar"))),
            ("lado desconocido", Box::new(|v| v["files"][0]["side"] = serde_json::json!("universal"))),
            ("sin hash", Box::new(|v| {
                v["files"][0].as_object_mut().unwrap().remove("sha512");
                v["files"][0].as_object_mut().unwrap().remove("sha1");
            })),
            ("sha1 inválido", Box::new(|v| {
                v["files"][1]["sha1"] = serde_json::json!("xyz");
            })),
            ("tamaño excesivo", Box::new(|v| {
                v["files"][0]["size"] = serde_json::json!(600_u64 * 1024 * 1024);
            })),
        ];
        for (label, mutate) in cases {
            let mut value = demo_manifest();
            mutate(&mut value);
            assert!(
                build_emsp_plan(manifest_from_value(value), CANONICAL, "demo").is_err(),
                "debió rechazar: {label}"
            );
        }
    }

    #[test]
    fn plan_supports_other_loaders_and_vanilla() {
        for (kind, expected, version) in [
            ("forge", ModLoader::Forge, Some("47.4.0")),
            ("neoforge", ModLoader::NeoForge, Some("21.1.1")),
            ("quilt", ModLoader::Quilt, Some("0.27.0")),
            ("vanilla", ModLoader::Vanilla, None),
        ] {
            let mut value = demo_manifest();
            value["loader"] = if kind == "vanilla" {
                serde_json::json!({"type": "vanilla"})
            } else {
                serde_json::json!({"type": kind, "version": version.unwrap()})
            };
            let plan = build_emsp_plan(manifest_from_value(value), CANONICAL, "demo").unwrap();
            assert_eq!(plan.loader, expected);
            assert_eq!(plan.loader_version.as_deref(), version);
        }
    }

    #[test]
    fn emsp_tracking_roundtrips_and_requires_manifest_url() {
        let info = initial_tracking(
            "instance-1",
            &InitialTrackSource::Emsp {
                manifest_url: CANONICAL.to_string(),
                manifest_hash: "f".repeat(64),
                version: Some("1.2.3".to_string()),
            },
            Some("Demo EMSP".to_string()),
            vec!["mods/a.jar".to_string()],
        );
        assert_eq!(info.source, "emsp");
        assert_eq!(info.source_url.as_deref(), Some(CANONICAL));
        assert_eq!(info.source_hash.as_deref(), Some("f".repeat(64).as_str()));
        assert_eq!(info.version_number.as_deref(), Some("1.2.3"));
        assert!(!info.auto_update);
        assert!(tracking_source_is_valid(&info));

        let serialized = serde_json::to_string(&info).unwrap();
        let parsed: ModpackTrackingInfo = serde_json::from_str(&serialized).unwrap();
        assert_eq!(parsed.source_url.as_deref(), Some(CANONICAL));

        let mut broken = info.clone();
        broken.source_url = None;
        assert!(!tracking_source_is_valid(&broken));
    }

    #[test]
    fn commit_any_replaces_managed_files_and_protects_local_ones() {
        let base = std::env::temp_dir().join(format!("visco-emsp-{}", Uuid::new_v4()));
        let root = base.join("instance");
        let stage = base.join("stage");
        std::fs::create_dir_all(root.join("config")).unwrap();
        std::fs::create_dir_all(stage.join("config")).unwrap();
        std::fs::create_dir_all(stage.join("mods")).unwrap();
        std::fs::write(root.join("config/old.cfg"), "old").unwrap();
        std::fs::write(root.join("config/updated.cfg"), "old-2").unwrap();
        std::fs::write(root.join("config/local.cfg"), "local").unwrap();
        std::fs::write(root.join("options.txt"), "old-options").unwrap();
        std::fs::write(stage.join("config/updated.cfg"), "new-2").unwrap();
        std::fs::write(stage.join("config/added.cfg"), "added").unwrap();
        std::fs::write(stage.join("mods/new.jar"), "jar").unwrap();
        std::fs::write(stage.join("options.txt"), "new-options").unwrap();
        std::fs::write(stage.join(TRACKING_FILE_NAME), "{}").unwrap();
        std::fs::write(stage.join("orbit-modpack.json"), "{}").unwrap();

        let old = vec![
            "config/old.cfg".to_string(),
            "config/updated.cfg".to_string(),
            "options.txt".to_string(),
        ];
        let new = vec![
            "config/updated.cfg".to_string(),
            "config/added.cfg".to_string(),
            "mods/new.jar".to_string(),
            "options.txt".to_string(),
        ];
        sharing::commit_any(&root, &stage, &old, &new).unwrap();

        assert!(!root.join("config/old.cfg").exists());
        assert_eq!(std::fs::read_to_string(root.join("config/updated.cfg")).unwrap(), "new-2");
        assert_eq!(std::fs::read_to_string(root.join("config/added.cfg")).unwrap(), "added");
        assert_eq!(std::fs::read_to_string(root.join("mods/new.jar")).unwrap(), "jar");
        assert_eq!(std::fs::read_to_string(root.join("options.txt")).unwrap(), "new-options");
        assert_eq!(std::fs::read_to_string(root.join("config/local.cfg")).unwrap(), "local");
        assert!(root.join(TRACKING_FILE_NAME).is_file());
        assert!(root.join("orbit-modpack.json").is_file());

        // Un archivo nuevo que existe localmente y no pertenece al pack no se pisa.
        let root2 = base.join("instance2");
        let stage2 = base.join("stage2");
        std::fs::create_dir_all(root2.join("config")).unwrap();
        std::fs::create_dir_all(stage2.join("config")).unwrap();
        std::fs::write(root2.join("config/existing.cfg"), "mine").unwrap();
        std::fs::write(stage2.join("config/existing.cfg"), "theirs").unwrap();
        std::fs::write(stage2.join(TRACKING_FILE_NAME), "{}").unwrap();
        std::fs::write(stage2.join("orbit-modpack.json"), "{}").unwrap();
        assert!(sharing::commit_any(
            &root2,
            &stage2,
            &[],
            &["config/existing.cfg".to_string()]
        )
        .is_err());
        assert_eq!(
            std::fs::read_to_string(root2.join("config/existing.cfg")).unwrap(),
            "mine"
        );

        // Si falta un archivo en staging se revierte lo ya movido.
        let root3 = base.join("instance3");
        let stage3 = base.join("stage3");
        std::fs::create_dir_all(&root3).unwrap();
        std::fs::create_dir_all(&stage3).unwrap();
        std::fs::write(root3.join("options.txt"), "original").unwrap();
        std::fs::write(stage3.join("options.txt"), "replacement").unwrap();
        std::fs::write(stage3.join(TRACKING_FILE_NAME), "{}").unwrap();
        std::fs::write(stage3.join("orbit-modpack.json"), "{}").unwrap();
        assert!(sharing::commit_any(
            &root3,
            &stage3,
            &["options.txt".to_string()],
            &["options.txt".to_string(), "config/missing.cfg".to_string()]
        )
        .is_err());
        assert_eq!(
            std::fs::read_to_string(root3.join("options.txt")).unwrap(),
            "original"
        );

        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    #[ignore = "requiere red"]
    async fn real_emsp_small_pack_downloads_verified() {
        let link = parse_emsp_link("EMSP:papelito69/fabric-26-4-e9e71f").unwrap();
        let client = hardened_http_client(60).unwrap();
        let (bytes, manifest) = fetch_emsp_manifest(&client, &link.manifest_url)
            .await
            .unwrap();
        assert!(!bytes.is_empty());
        let plan = build_emsp_plan(manifest, &link.manifest_url, &link.slug).unwrap();
        assert!(!plan.files.is_empty());
        let base = std::env::temp_dir().join(format!("visco-emsp-real-{}", Uuid::new_v4()));
        fs::create_dir_all(&base).await.unwrap();
        let managed = download_emsp_files(None, "test", &client, &plan.files, &base)
            .await
            .unwrap();
        assert_eq!(managed.len(), plan.files.len());
        for file in &plan.files {
            assert!(
                base.join(&file.rel_path).is_file(),
                "falta {}",
                file.rel_key
            );
        }
        let _ = fs::remove_dir_all(&base).await;
    }

    #[tokio::test]
    #[ignore = "requiere red"]
    async fn real_emsp_requested_pack_manifest_parses() {
        let link =
            parse_emsp_link("EMSP:papelito69/cobblemon-definitive-jugadores-bd77a2").unwrap();
        let client = hardened_http_client(60).unwrap();
        let (_bytes, manifest) = fetch_emsp_manifest(&client, &link.manifest_url)
            .await
            .unwrap();
        let plan = build_emsp_plan(manifest, &link.manifest_url, &link.slug).unwrap();
        assert_eq!(plan.name, "Cobblemon EMSP Edition");
        assert_eq!(plan.mc_version, "1.21.1");
        assert_eq!(plan.loader, ModLoader::Fabric);
        assert_eq!(plan.loader_version.as_deref(), Some("0.20.1"));
        assert!(plan.files.len() > 1000);
        assert!(plan
            .files
            .iter()
            .any(|file| file.rel_key.starts_with("config/")));
        assert!(plan
            .files
            .iter()
            .any(|file| file.rel_key.starts_with("mods/")));
    }
}

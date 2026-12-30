use std::fs as std_fs;
use std::io::{Cursor, Read};
use std::path::{Component, Path, PathBuf};
use std::time::{Duration, UNIX_EPOCH};

use serde::Serialize;
use serde_json::Value as JsonValue;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_opener::OpenerExt;
use tokio::fs;
use zip::ZipArchive;

use crate::instances;
use crate::launcher::LauncherState;
use crate::security::{atomic_write_bytes, safe_relative_path};

const MAX_METADATA_BYTES: u64 = 512 * 1024; // 512 KB máx. por archivo de manifiesto dentro del JAR
const MAX_IMPORT_JAR_BYTES: u64 = 256 * 1024 * 1024; // 256 MB máx. por archivo .jar importado
const MAX_IMPORT_BATCH: usize = 100;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledModItem {
    pub file_name: String,
    pub enabled: bool,
    pub mod_id: Option<String>,
    pub name: String,
    pub version: Option<String>,
    pub authors: Vec<String>,
    pub description: Option<String>,
    pub loader_hint: Option<String>,
    pub size_bytes: u64,
    pub modified_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportModsResult {
    pub imported: Vec<InstalledModItem>,
    pub skipped: Vec<String>,
}

/// Valida estrictamente el nombre de un archivo de mod (.jar o .jar.disabled),
/// bloqueando cualquier intento de Path Traversal (`..`, `/`, `\`, `:`, caracteres de control o nombres reservados).
pub fn validate_mod_file_name(file_name: &str) -> Result<String, String> {
    let trimmed = file_name.trim();
    if trimmed.is_empty()
        || trimmed.len() > 220
        || trimmed.starts_with('.')
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains("..")
        || trimmed.contains(':')
        || trimmed.bytes().any(|b| b < 0x20)
    {
        return Err("Nombre de archivo de mod inválido o inseguro.".to_string());
    }

    let clean = safe_relative_path(trimmed)?;
    let mut comps = clean.components();
    match (comps.next(), comps.next()) {
        (Some(Component::Normal(_)), None) => {}
        _ => return Err("El nombre del mod debe ser un archivo simple sin subdirectorios.".to_string()),
    }

    let lower = trimmed.to_ascii_lowercase();
    let valid_ext = if let Some(stem) = lower.strip_suffix(".jar.disabled") {
        !stem.is_empty()
    } else if let Some(stem) = lower.strip_suffix(".jar") {
        !stem.is_empty()
    } else {
        false
    };

    if !valid_ext {
        return Err("Solo se permiten archivos de mod con extensión .jar o .jar.disabled.".to_string());
    }

    Ok(trimmed.to_string())
}

fn is_disabled_mod_name(file_name: &str) -> bool {
    file_name.to_ascii_lowercase().ends_with(".jar.disabled")
}

async fn resolve_instance_mods_dir(app: &AppHandle, instance_id: &str) -> Result<(String, PathBuf), String> {
    let valid_id = instances::validate_instance_id(instance_id)?;
    let inst_dir = instances::instance_dir(app, &valid_id)?;

    if !fs::try_exists(inst_dir.join("instance.json"))
        .await
        .unwrap_or(false)
    {
        return Err("La instancia seleccionada no existe en disco.".to_string());
    }

    let mods_dir = inst_dir.join("mods");
    fs::create_dir_all(&mods_dir)
        .await
        .map_err(|e| format!("No se pudo acceder a la carpeta mods de la instancia: {e}"))?;

    let canonical_mods = fs::canonicalize(&mods_dir)
        .await
        .map_err(|e| format!("No se pudo resolver la ruta canónica de mods: {e}"))?;

    Ok((valid_id, canonical_mods))
}

async fn resolve_existing_mod_path(mods_dir_canonical: &Path, file_name: &str) -> Result<PathBuf, String> {
    let safe_name = validate_mod_file_name(file_name)?;
    let candidate = mods_dir_canonical.join(&safe_name);

    let sym_meta = fs::symlink_metadata(&candidate)
        .await
        .map_err(|_| format!("El mod '{safe_name}' no existe en la carpeta mods."))?;
    if sym_meta.file_type().is_symlink() || !sym_meta.file_type().is_file() {
        return Err("Se rechazó el acceso a un enlace simbólico o elemento no válido.".to_string());
    }

    let canonical_file = fs::canonicalize(&candidate)
        .await
        .map_err(|e| format!("No se pudo verificar la ubicación del mod: {e}"))?;

    if !canonical_file.starts_with(mods_dir_canonical)
        || canonical_file.parent() != Some(mods_dir_canonical)
    {
        return Err("Acceso denegado: la ruta se encuentra fuera de la carpeta mods de la instancia.".to_string());
    }

    Ok(canonical_file)
}

async fn ensure_instance_not_running(
    app: &AppHandle,
    launcher_state: &LauncherState,
    valid_id: &str,
) -> Result<(), String> {
    if app.state::<crate::content::ContentState>().active_installs.lock().await.contains(valid_id) {
        return Err("Espera a que termine la instalación o sincronización de la instancia.".into());
    }
    let running = launcher_state.running.lock().await;
    if running.contains_key(valid_id) {
        return Err(
            "No puedes modificar los mods mientras Minecraft está en ejecución. Detén la instancia primero."
                .to_string(),
        );
    }
    Ok(())
}

fn clean_text(raw: &str, max_chars: usize) -> Option<String> {
    let collapsed = raw
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let trimmed = collapsed.trim();
    if trimmed.is_empty() {
        return None;
    }
    if trimmed.chars().count() <= max_chars {
        Some(trimmed.to_string())
    } else {
        let mut truncated: String = trimmed.chars().take(max_chars.saturating_sub(1)).collect();
        truncated.push('…');
        Some(truncated)
    }
}

fn fallback_mod_name(file_name: &str) -> String {
    let lower = file_name.to_ascii_lowercase();
    let strip_len = if lower.ends_with(".jar.disabled") {
        ".jar.disabled".len()
    } else if lower.ends_with(".jar") {
        ".jar".len()
    } else {
        0
    };
    let stem = &file_name[..file_name.len().saturating_sub(strip_len)];
    if stem.is_empty() {
        file_name.to_string()
    } else {
        stem.to_string()
    }
}

fn read_zip_text_entry(archive: &mut ZipArchive<std_fs::File>, entry_name: &str) -> Option<String> {
    let entry = archive.by_name(entry_name).ok()?;
    let mut buf = Vec::new();
    entry
        .take(MAX_METADATA_BYTES)
        .read_to_end(&mut buf)
        .ok()?;
    Some(String::from_utf8_lossy(&buf).into_owned())
}

fn extract_manifest_version(archive: &mut ZipArchive<std_fs::File>) -> Option<String> {
    let raw = read_zip_text_entry(archive, "META-INF/MANIFEST.MF")?;
    for line in raw.lines() {
        if let Some(val) = line.strip_prefix("Implementation-Version:") {
            if let Some(clean) = clean_text(val, 64) {
                return Some(clean);
            }
        }
    }
    None
}

#[derive(Default)]
struct ParsedModMetadata {
    mod_id: Option<String>,
    name: Option<String>,
    version: Option<String>,
    authors: Vec<String>,
    description: Option<String>,
    loader_hint: Option<String>,
}

fn parse_fabric_json(raw: &str) -> Option<ParsedModMetadata> {
    let json: JsonValue = serde_json::from_str(raw).ok()?;
    let mut authors = Vec::new();
    if let Some(arr) = json.get("authors").and_then(|v| v.as_array()) {
        for item in arr.iter().take(4) {
            if let Some(s) = item.as_str().and_then(|s| clean_text(s, 60)) {
                authors.push(s);
            } else if let Some(s) = item
                .get("name")
                .and_then(|v| v.as_str())
                .and_then(|s| clean_text(s, 60))
            {
                authors.push(s);
            }
        }
    }
    Some(ParsedModMetadata {
        mod_id: json
            .get("id")
            .and_then(|v| v.as_str())
            .and_then(|s| clean_text(s, 80)),
        name: json
            .get("name")
            .and_then(|v| v.as_str())
            .and_then(|s| clean_text(s, 100)),
        version: json
            .get("version")
            .and_then(|v| v.as_str())
            .and_then(|s| clean_text(s, 64)),
        authors,
        description: json
            .get("description")
            .and_then(|v| v.as_str())
            .and_then(|s| clean_text(s, 220)),
        loader_hint: Some("Fabric".to_string()),
    })
}

fn parse_quilt_json(raw: &str) -> Option<ParsedModMetadata> {
    let json: JsonValue = serde_json::from_str(raw).ok()?;
    let ql = json.get("quilt_loader")?;
    let meta = ql.get("metadata");
    let mut authors = Vec::new();
    if let Some(contribs) = meta
        .and_then(|m| m.get("contributors"))
        .and_then(|v| v.as_object())
    {
        for key in contribs.keys().take(4) {
            if let Some(clean) = clean_text(key, 60) {
                authors.push(clean);
            }
        }
    }
    Some(ParsedModMetadata {
        mod_id: ql
            .get("id")
            .and_then(|v| v.as_str())
            .and_then(|s| clean_text(s, 80)),
        name: meta
            .and_then(|m| m.get("name"))
            .and_then(|v| v.as_str())
            .and_then(|s| clean_text(s, 100)),
        version: ql
            .get("version")
            .and_then(|v| v.as_str())
            .and_then(|s| clean_text(s, 64)),
        authors,
        description: meta
            .and_then(|m| m.get("description"))
            .and_then(|v| v.as_str())
            .and_then(|s| clean_text(s, 220)),
        loader_hint: Some("Quilt".to_string()),
    })
}

fn parse_mods_toml(
    raw: &str,
    loader_label: &str,
    manifest_version: Option<&str>,
) -> Option<ParsedModMetadata> {
    let doc: toml::Value = toml::from_str(raw).ok()?;
    let first_mod = doc.get("mods")?.as_array()?.first()?;

    let raw_version = first_mod.get("version").and_then(|v| v.as_str());
    let resolved_version = match raw_version {
        Some(v) if v.contains("${file.jarVersion}") => {
            manifest_version.and_then(|mv| clean_text(mv, 64))
        }
        Some(v) => clean_text(v, 64),
        None => manifest_version.and_then(|mv| clean_text(mv, 64)),
    };

    let mut authors = Vec::new();
    if let Some(author_val) = first_mod.get("authors") {
        if let Some(s) = author_val.as_str() {
            for part in s.split(',').take(4) {
                if let Some(clean) = clean_text(part, 60) {
                    authors.push(clean);
                }
            }
        } else if let Some(arr) = author_val.as_array() {
            for item in arr.iter().take(4) {
                if let Some(s) = item.as_str().and_then(|v| clean_text(v, 60)) {
                    authors.push(s);
                }
            }
        }
    }

    Some(ParsedModMetadata {
        mod_id: first_mod
            .get("modId")
            .and_then(|v| v.as_str())
            .and_then(|s| clean_text(s, 80)),
        name: first_mod
            .get("displayName")
            .and_then(|v| v.as_str())
            .and_then(|s| clean_text(s, 100)),
        version: resolved_version,
        authors,
        description: first_mod
            .get("description")
            .and_then(|v| v.as_str())
            .and_then(|s| clean_text(s, 220)),
        loader_hint: Some(loader_label.to_string()),
    })
}

fn parse_legacy_mcmod_info(raw: &str) -> Option<ParsedModMetadata> {
    let json: JsonValue = serde_json::from_str(raw).ok()?;
    let entry = if let Some(arr) = json.as_array() {
        arr.first()?
    } else {
        json.get("modList")?.as_array()?.first()?
    };

    let mut authors = Vec::new();
    if let Some(arr) = entry.get("authorList").and_then(|v| v.as_array()) {
        for item in arr.iter().take(4) {
            if let Some(s) = item.as_str().and_then(|v| clean_text(v, 60)) {
                authors.push(s);
            }
        }
    }

    Some(ParsedModMetadata {
        mod_id: entry
            .get("modid")
            .and_then(|v| v.as_str())
            .and_then(|s| clean_text(s, 80)),
        name: entry
            .get("name")
            .and_then(|v| v.as_str())
            .and_then(|s| clean_text(s, 100)),
        version: entry
            .get("version")
            .and_then(|v| v.as_str())
            .and_then(|s| clean_text(s, 64)),
        authors,
        description: entry
            .get("description")
            .and_then(|v| v.as_str())
            .and_then(|s| clean_text(s, 220)),
        loader_hint: Some("Forge".to_string()),
    })
}

fn inspect_mod_jar_blocking(path: &Path, file_name: String) -> InstalledModItem {
    let enabled = !is_disabled_mod_name(&file_name);
    let (size_bytes, modified_at) = std_fs::metadata(path)
        .map(|meta| {
            let mod_ts = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64);
            (meta.len(), mod_ts)
        })
        .unwrap_or((0, None));

    let parsed = (|| -> Option<ParsedModMetadata> {
        let file = std_fs::File::open(path).ok()?;
        let mut archive = ZipArchive::new(file).ok()?;
        let manifest_ver = extract_manifest_version(&mut archive);

        if let Some(raw) = read_zip_text_entry(&mut archive, "fabric.mod.json") {
            if let Some(meta) = parse_fabric_json(&raw) {
                return Some(meta);
            }
        }
        if let Some(raw) = read_zip_text_entry(&mut archive, "quilt.mod.json") {
            if let Some(meta) = parse_quilt_json(&raw) {
                return Some(meta);
            }
        }
        if let Some(raw) = read_zip_text_entry(&mut archive, "META-INF/neoforge.mods.toml") {
            if let Some(meta) = parse_mods_toml(&raw, "NeoForge", manifest_ver.as_deref()) {
                return Some(meta);
            }
        }
        if let Some(raw) = read_zip_text_entry(&mut archive, "META-INF/mods.toml") {
            if let Some(meta) = parse_mods_toml(&raw, "Forge", manifest_ver.as_deref()) {
                return Some(meta);
            }
        }
        if let Some(raw) = read_zip_text_entry(&mut archive, "mcmod.info") {
            if let Some(meta) = parse_legacy_mcmod_info(&raw) {
                return Some(meta);
            }
        }
        None
    })()
    .unwrap_or_default();

    let display_name = parsed
        .name
        .filter(|n| !n.is_empty())
        .unwrap_or_else(|| fallback_mod_name(&file_name));

    InstalledModItem {
        file_name,
        enabled,
        mod_id: parsed.mod_id,
        name: display_name,
        version: parsed.version,
        authors: parsed.authors,
        description: parsed.description,
        loader_hint: parsed.loader_hint,
        size_bytes,
        modified_at,
    }
}

#[tauri::command]
pub async fn list_instance_mods(
    app: AppHandle,
    instance_id: String,
) -> Result<Vec<InstalledModItem>, String> {
    let (_valid_id, mods_dir) = resolve_instance_mods_dir(&app, &instance_id).await?;

    let mut entries = fs::read_dir(&mods_dir)
        .await
        .map_err(|e| format!("No se pudo leer la carpeta mods: {e}"))?;

    let mut candidates: Vec<(PathBuf, String)> = Vec::new();
    while let Some(entry) = entries
        .next_entry()
        .await
        .map_err(|e| format!("Error escaneando la carpeta mods: {e}"))?
    {
        let file_type = match entry.file_type().await {
            Ok(ft) => ft,
            Err(_) => continue,
        };
        if file_type.is_symlink() || !file_type.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        if validate_mod_file_name(&name).is_err() {
            continue;
        }
        candidates.push((entry.path(), name));
    }

    let mut mods = tokio::task::spawn_blocking(move || {
        candidates
            .into_iter()
            .map(|(path, name)| inspect_mod_jar_blocking(&path, name))
            .collect::<Vec<_>>()
    })
    .await
    .map_err(|e| format!("Error leyendo metadatos de mods: {e}"))?;

    mods.sort_by(|a, b| {
        b.enabled
            .cmp(&a.enabled)
            .then_with(|| a.name.to_ascii_lowercase().cmp(&b.name.to_ascii_lowercase()))
            .then_with(|| a.file_name.to_ascii_lowercase().cmp(&b.file_name.to_ascii_lowercase()))
    });

    Ok(mods)
}

#[tauri::command]
pub async fn toggle_instance_mod(
    app: AppHandle,
    launcher_state: State<'_, LauncherState>,
    instance_id: String,
    file_name: String,
    enabled: bool,
) -> Result<InstalledModItem, String> {
    let (valid_id, mods_dir) = resolve_instance_mods_dir(&app, &instance_id).await?;
    ensure_instance_not_running(&app, &launcher_state, &valid_id).await?;

    let current_name = validate_mod_file_name(&file_name)?;
    let src_path = resolve_existing_mod_path(&mods_dir, &current_name).await?;

    let currently_enabled = !is_disabled_mod_name(&current_name);
    if currently_enabled == enabled {
        return tokio::task::spawn_blocking(move || inspect_mod_jar_blocking(&src_path, current_name))
            .await
            .map_err(|e| format!("Error leyendo información del mod: {e}"));
    }

    let target_name = if enabled {
        let len_without_disabled = current_name.len().saturating_sub(".disabled".len());
        current_name[..len_without_disabled].to_string()
    } else {
        format!("{current_name}.disabled")
    };
    let safe_target_name = validate_mod_file_name(&target_name)?;
    let dst_path = mods_dir.join(&safe_target_name);

    if dst_path.parent() != Some(mods_dir.as_path()) {
        return Err("Destino de mod fuera de la carpeta autorizada.".to_string());
    }
    if fs::try_exists(&dst_path).await.unwrap_or(false) {
        return Err(format!(
            "Ya existe otro archivo llamado '{safe_target_name}' en la carpeta mods."
        ));
    }

    let mut last_err = None;
    for attempt in 0..4u8 {
        match fs::rename(&src_path, &dst_path).await {
            Ok(()) => {
                last_err = None;
                break;
            }
            Err(e) => {
                last_err = Some(e);
                if attempt < 3 {
                    tokio::time::sleep(Duration::from_millis(40 * (attempt as u64 + 1))).await;
                }
            }
        }
    }
    if let Some(e) = last_err {
        return Err(format!(
            "No se pudo cambiar el estado del mod (comprueba que no esté bloqueado): {e}"
        ));
    }

    tokio::task::spawn_blocking(move || inspect_mod_jar_blocking(&dst_path, safe_target_name))
        .await
        .map_err(|e| format!("Error leyendo metadatos del mod actualizado: {e}"))
}

#[tauri::command]
pub async fn delete_instance_mod(
    app: AppHandle,
    launcher_state: State<'_, LauncherState>,
    instance_id: String,
    file_name: String,
) -> Result<(), String> {
    let (valid_id, mods_dir) = resolve_instance_mods_dir(&app, &instance_id).await?;
    ensure_instance_not_running(&app, &launcher_state, &valid_id).await?;

    let target_path = resolve_existing_mod_path(&mods_dir, &file_name).await?;

    let mut last_err = None;
    for attempt in 0..4u8 {
        match fs::remove_file(&target_path).await {
            Ok(()) => {
                last_err = None;
                break;
            }
            Err(e) => {
                last_err = Some(e);
                if attempt < 3 {
                    tokio::time::sleep(Duration::from_millis(40 * (attempt as u64 + 1))).await;
                }
            }
        }
    }
    if let Some(e) = last_err {
        return Err(format!("No se pudo eliminar el mod: {e}"));
    }

    Ok(())
}

#[tauri::command]
pub async fn import_local_mods(
    app: AppHandle,
    launcher_state: State<'_, LauncherState>,
    instance_id: String,
    paths: Vec<String>,
) -> Result<ImportModsResult, String> {
    if paths.is_empty() {
        return Ok(ImportModsResult {
            imported: Vec::new(),
            skipped: Vec::new(),
        });
    }
    if paths.len() > MAX_IMPORT_BATCH {
        return Err(format!(
            "Puedes importar como máximo {MAX_IMPORT_BATCH} archivos .jar por operación."
        ));
    }

    let (valid_id, mods_dir) = resolve_instance_mods_dir(&app, &instance_id).await?;
    ensure_instance_not_running(&app, &launcher_state, &valid_id).await?;

    let mut imported = Vec::new();
    let mut skipped = Vec::new();

    for raw_path in paths {
        let src = PathBuf::from(raw_path.trim());
        let Some(fname_os) = src.file_name() else {
            skipped.push(format!("{raw_path}: ruta inválida"));
            continue;
        };
        let fname = fname_os.to_string_lossy().to_string();
        if !fname.to_ascii_lowercase().ends_with(".jar") {
            skipped.push(format!("{fname}: solo se admiten archivos .jar"));
            continue;
        }
        let safe_name = match validate_mod_file_name(&fname) {
            Ok(name) => name,
            Err(err) => {
                skipped.push(format!("{fname}: {err}"));
                continue;
            }
        };

        let meta = match fs::metadata(&src).await {
            Ok(m) if m.is_file() => m,
            _ => {
                skipped.push(format!("{safe_name}: archivo no encontrado o no es un archivo regular"));
                continue;
            }
        };
        if meta.len() == 0 || meta.len() > MAX_IMPORT_JAR_BYTES {
            skipped.push(format!("{safe_name}: tamaño inválido (máx. 256 MB)"));
            continue;
        }

        let bytes = match fs::read(&src).await {
            Ok(b) => b,
            Err(e) => {
                skipped.push(format!("{safe_name}: error de lectura ({e})"));
                continue;
            }
        };

        // Validar que el archivo sea realmente un archivo ZIP/JAR íntegro
        let bytes_check = bytes.clone();
        let is_valid_jar = tokio::task::spawn_blocking(move || {
            if bytes_check.len() < 4 || &bytes_check[0..2] != b"PK" {
                return false;
            }
            ZipArchive::new(Cursor::new(bytes_check)).is_ok()
        })
        .await
        .unwrap_or(false);

        if !is_valid_jar {
            skipped.push(format!("{safe_name}: no es un archivo .jar válido"));
            continue;
        }

        let dest = mods_dir.join(&safe_name);
        if dest.parent() != Some(mods_dir.as_path()) {
            skipped.push(format!("{safe_name}: ruta de destino rechazada"));
            continue;
        }

        if let Err(e) = atomic_write_bytes(&dest, &bytes).await {
            skipped.push(format!("{safe_name}: {e}"));
            continue;
        }

        let dest_for_meta = dest.clone();
        let name_for_meta = safe_name.clone();
        if let Ok(item) =
            tokio::task::spawn_blocking(move || inspect_mod_jar_blocking(&dest_for_meta, name_for_meta))
                .await
        {
            imported.push(item);
        }
    }

    Ok(ImportModsResult { imported, skipped })
}

#[tauri::command]
pub async fn open_instance_mods_folder(
    app: AppHandle,
    instance_id: String,
) -> Result<(), String> {
    let (_valid_id, mods_dir) = resolve_instance_mods_dir(&app, &instance_id).await?;
    let path_str = mods_dir.to_string_lossy().to_string();
    app.opener()
        .open_path(path_str, None::<&str>)
        .map_err(|e| format!("No se pudo abrir la carpeta mods: {e}"))
}

// ---------------------------------------------------------------------------
// Contenido completo por instancia: mods, texturas, shaders y data packs
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstalledContentItem {
    pub file_name: String,
    pub kind: String,
    pub enabled: bool,
    pub mod_id: Option<String>,
    pub name: String,
    pub version: Option<String>,
    pub authors: Vec<String>,
    pub description: Option<String>,
    pub loader_hint: Option<String>,
    pub size_bytes: u64,
    pub modified_at: Option<i64>,
}

const CONTENT_KINDS: [(&str, &str); 4] = [
    ("mod", "mods"),
    ("resourcepack", "resourcepacks"),
    ("shader", "shaderpacks"),
    ("datapack", "datapacks"),
];

fn content_folder_for_kind(kind: &str) -> Result<&'static str, String> {
    CONTENT_KINDS
        .iter()
        .find(|(k, _)| *k == kind)
        .map(|(_, folder)| *folder)
        .ok_or_else(|| "Tipo de contenido no soportado.".to_string())
}

fn validate_content_file_name(kind: &str, file_name: &str) -> Result<String, String> {
    if kind == "mod" {
        return validate_mod_file_name(file_name);
    }
    let trimmed = file_name.trim();
    if trimmed.is_empty()
        || trimmed.len() > 220
        || trimmed.starts_with('.')
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains("..")
        || trimmed.contains(':')
        || trimmed.bytes().any(|b| b < 0x20)
    {
        return Err("Nombre de archivo de contenido inválido o inseguro.".to_string());
    }
    let clean = safe_relative_path(trimmed)?;
    let mut comps = clean.components();
    match (comps.next(), comps.next()) {
        (Some(Component::Normal(_)), None) => {}
        _ => {
            return Err(
                "El archivo debe estar en la raíz de la carpeta de contenido.".to_string()
            )
        }
    }
    let lower = trimmed.to_ascii_lowercase();
    let base = lower.strip_suffix(".disabled").unwrap_or(&lower);
    if !base.ends_with(".zip") || base.len() <= 4 {
        return Err(
            "Solo se permiten paquetes .zip (o .zip.disabled) en esta carpeta.".to_string(),
        );
    }
    Ok(trimmed.to_string())
}

fn build_content_item_blocking(
    path: &Path,
    kind: &str,
    file_name: String,
) -> InstalledContentItem {
    if kind == "mod" {
        let m = inspect_mod_jar_blocking(path, file_name);
        return InstalledContentItem {
            file_name: m.file_name,
            kind: "mod".to_string(),
            enabled: m.enabled,
            mod_id: m.mod_id,
            name: m.name,
            version: m.version,
            authors: m.authors,
            description: m.description,
            loader_hint: m.loader_hint,
            size_bytes: m.size_bytes,
            modified_at: m.modified_at,
        };
    }

    let lower = file_name.to_ascii_lowercase();
    let enabled = !lower.ends_with(".disabled");
    let (size_bytes, modified_at) = std_fs::metadata(path)
        .map(|meta| {
            let ts = meta
                .modified()
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_millis() as i64);
            (meta.len(), ts)
        })
        .unwrap_or((0, None));

    let suffix_len = if lower.ends_with(".zip.disabled") {
        ".zip.disabled".len()
    } else if lower.ends_with(".zip") {
        ".zip".len()
    } else {
        0
    };
    let stem = &file_name[..file_name.len().saturating_sub(suffix_len)];
    let display = stem.replace('_', " ").trim().to_string();
    let display_name = if display.is_empty() {
        fallback_mod_name(&file_name)
    } else {
        display
    };

    InstalledContentItem {
        file_name,
        kind: kind.to_string(),
        enabled,
        mod_id: None,
        name: display_name,
        version: None,
        authors: Vec::new(),
        description: None,
        loader_hint: None,
        size_bytes,
        modified_at,
    }
}

async fn resolve_instance_content_root(
    app: &AppHandle,
    instance_id: &str,
) -> Result<(String, PathBuf), String> {
    let valid_id = instances::validate_instance_id(instance_id)?;
    let inst_dir = instances::instance_dir(app, &valid_id)?;

    if !fs::try_exists(inst_dir.join("instance.json"))
        .await
        .unwrap_or(false)
    {
        return Err("La instancia seleccionada no existe en disco.".to_string());
    }

    Ok((valid_id, inst_dir))
}

async fn resolve_instance_content_folder(
    app: &AppHandle,
    instance_id: &str,
    kind: &str,
) -> Result<(String, PathBuf), String> {
    let folder = content_folder_for_kind(kind)?;
    let (valid_id, inst_dir) = resolve_instance_content_root(app, instance_id).await?;
    let dir = inst_dir.join(folder);
    fs::create_dir_all(&dir)
        .await
        .map_err(|e| format!("No se pudo acceder a la carpeta {folder} de la instancia: {e}"))?;
    let canonical = fs::canonicalize(&dir)
        .await
        .map_err(|e| format!("No se pudo resolver la ruta canónica de {folder}: {e}"))?;
    Ok((valid_id, canonical))
}

async fn resolve_existing_content_path(
    dir_canonical: &Path,
    kind: &str,
    file_name: &str,
) -> Result<PathBuf, String> {
    let safe_name = validate_content_file_name(kind, file_name)?;
    let candidate = dir_canonical.join(&safe_name);

    let sym_meta = fs::symlink_metadata(&candidate)
        .await
        .map_err(|_| format!("El archivo '{safe_name}' no existe en la carpeta de contenido."))?;
    if sym_meta.file_type().is_symlink() || !sym_meta.file_type().is_file() {
        return Err("Se rechazó el acceso a un enlace simbólico o elemento no válido.".to_string());
    }

    let canonical_file = fs::canonicalize(&candidate)
        .await
        .map_err(|e| format!("No se pudo verificar la ubicación del archivo: {e}"))?;

    if !canonical_file.starts_with(dir_canonical)
        || canonical_file.parent() != Some(dir_canonical)
    {
        return Err(
            "Acceso denegado: la ruta se encuentra fuera de la carpeta de contenido de la instancia."
                .to_string(),
        );
    }

    Ok(canonical_file)
}

#[tauri::command]
pub async fn list_instance_content(
    app: AppHandle,
    instance_id: String,
) -> Result<Vec<InstalledContentItem>, String> {
    let (_valid_id, inst_dir) = resolve_instance_content_root(&app, &instance_id).await?;
    let mut items: Vec<InstalledContentItem> = Vec::new();

    for (kind, folder) in CONTENT_KINDS {
        let dir = inst_dir.join(folder);
        if !fs::try_exists(&dir).await.unwrap_or(false) {
            continue;
        }
        let canonical = match fs::canonicalize(&dir).await {
            Ok(c) => c,
            Err(_) => continue,
        };
        let mut entries = match fs::read_dir(&canonical).await {
            Ok(e) => e,
            Err(_) => continue,
        };

        let mut candidates: Vec<(PathBuf, String)> = Vec::new();
        while let Some(entry) = entries
            .next_entry()
            .await
            .map_err(|e| format!("Error escaneando la carpeta {folder}: {e}"))?
        {
            let file_type = match entry.file_type().await {
                Ok(ft) => ft,
                Err(_) => continue,
            };
            if file_type.is_symlink() || !file_type.is_file() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if validate_content_file_name(kind, &name).is_err() {
                continue;
            }
            candidates.push((entry.path(), name));
        }

        let kind_owned = kind.to_string();
        let built = tokio::task::spawn_blocking(move || {
            candidates
                .into_iter()
                .map(|(path, name)| build_content_item_blocking(&path, &kind_owned, name))
                .collect::<Vec<_>>()
        })
        .await
        .map_err(|e| format!("Error leyendo metadatos del contenido: {e}"))?;

        items.extend(built);
    }

    let kind_order = |k: &str| match k {
        "mod" => 0,
        "resourcepack" => 1,
        "shader" => 2,
        _ => 3,
    };
    items.sort_by(|a, b| {
        kind_order(&a.kind)
            .cmp(&kind_order(&b.kind))
            .then_with(|| b.enabled.cmp(&a.enabled))
            .then_with(|| {
                a.name
                    .to_ascii_lowercase()
                    .cmp(&b.name.to_ascii_lowercase())
            })
            .then_with(|| {
                a.file_name
                    .to_ascii_lowercase()
                    .cmp(&b.file_name.to_ascii_lowercase())
            })
    });

    Ok(items)
}

#[tauri::command]
pub async fn toggle_instance_content(
    app: AppHandle,
    launcher_state: State<'_, LauncherState>,
    instance_id: String,
    kind: String,
    file_name: String,
    enabled: bool,
) -> Result<InstalledContentItem, String> {
    let _ = content_folder_for_kind(&kind)?;
    let (valid_id, dir) = resolve_instance_content_folder(&app, &instance_id, &kind).await?;
    ensure_instance_not_running(&app, &launcher_state, &valid_id).await?;

    let current_name = validate_content_file_name(&kind, &file_name)?;
    let src_path = resolve_existing_content_path(&dir, &kind, &current_name).await?;
    let currently_enabled = !current_name.to_ascii_lowercase().ends_with(".disabled");
    if currently_enabled == enabled {
        let kind_owned = kind.clone();
        return tokio::task::spawn_blocking(move || {
            build_content_item_blocking(&src_path, &kind_owned, current_name)
        })
        .await
        .map_err(|e| format!("Error leyendo información del archivo: {e}"));
    }

    let target_name = if enabled {
        current_name[..current_name.len() - ".disabled".len()].to_string()
    } else {
        format!("{current_name}.disabled")
    };
    let safe_target = validate_content_file_name(&kind, &target_name)?;
    let dst_path = dir.join(&safe_target);

    if dst_path.parent() != Some(dir.as_path()) {
        return Err("Destino de contenido fuera de la carpeta autorizada.".to_string());
    }
    if fs::try_exists(&dst_path).await.unwrap_or(false) {
        return Err(format!(
            "Ya existe otro archivo llamado '{safe_target}' en la carpeta."
        ));
    }

    let mut last_err = None;
    for attempt in 0..4u8 {
        match fs::rename(&src_path, &dst_path).await {
            Ok(()) => {
                last_err = None;
                break;
            }
            Err(e) => {
                last_err = Some(e);
                if attempt < 3 {
                    tokio::time::sleep(Duration::from_millis(40 * (attempt as u64 + 1))).await;
                }
            }
        }
    }
    if let Some(e) = last_err {
        return Err(format!(
            "No se pudo cambiar el estado del archivo (comprueba que no esté bloqueado): {e}"
        ));
    }

    tokio::task::spawn_blocking(move || {
        build_content_item_blocking(&dst_path, &kind, safe_target)
    })
    .await
    .map_err(|e| format!("Error leyendo información del archivo actualizado: {e}"))
}

#[tauri::command]
pub async fn delete_instance_content(
    app: AppHandle,
    launcher_state: State<'_, LauncherState>,
    instance_id: String,
    kind: String,
    file_name: String,
) -> Result<(), String> {
    let _ = content_folder_for_kind(&kind)?;
    let (valid_id, dir) = resolve_instance_content_folder(&app, &instance_id, &kind).await?;
    ensure_instance_not_running(&app, &launcher_state, &valid_id).await?;

    let target_path = resolve_existing_content_path(&dir, &kind, &file_name).await?;

    let mut last_err = None;
    for attempt in 0..4u8 {
        match fs::remove_file(&target_path).await {
            Ok(()) => {
                last_err = None;
                break;
            }
            Err(e) => {
                last_err = Some(e);
                if attempt < 3 {
                    tokio::time::sleep(Duration::from_millis(40 * (attempt as u64 + 1))).await;
                }
            }
        }
    }
    if let Some(e) = last_err {
        return Err(format!("No se pudo eliminar el archivo: {e}"));
    }

    Ok(())
}

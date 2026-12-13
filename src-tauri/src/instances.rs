use std::path::{Path, PathBuf};

use base64::{engine::general_purpose, Engine as _};
use chrono::Utc;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_opener::OpenerExt;
use tokio::fs;
use tokio::io::AsyncReadExt;
use tokio::sync::Mutex;
use uuid::Uuid;

use crate::models::{
    CreateInstancePayload, HomeBackgroundItem, Instance, ModLoader, UpdateInstancePayload,
};
use crate::security::{
    atomic_write_bytes, fetch_bytes_limited, hardened_http_client, sanitize_icon_to_png,
    validate_https_url, ALLOWED_ICON_HOSTS,
};

const COVER_EXTENSIONS: &[(&str, &str)] = &[
    ("mp4", "video"),
    ("webm", "video"),
    ("gif", "gif"),
    ("webp", "image"),
    ("png", "image"),
    ("jpg", "image"),
    ("jpeg", "image"),
];
const MAX_COVER_IMAGE_BYTES: u64 = 25 * 1024 * 1024; // 25 MB (PNG/JPG/WebP/GIF animado)
const MAX_COVER_VIDEO_BYTES: u64 = 150 * 1024 * 1024; // 150 MB (MP4/WebM)

fn cover_media_type_for_ext(ext: &str) -> Option<&'static str> {
    let lower = ext.to_ascii_lowercase();
    COVER_EXTENSIONS
        .iter()
        .find(|(e, _)| *e == lower.as_str())
        .map(|(_, kind)| *kind)
}

fn validate_cover_magic(ext: &str, header: &[u8]) -> Result<(), String> {
    let ok = match ext {
        "png" => header.starts_with(&[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A]),
        "jpg" | "jpeg" => header.starts_with(&[0xFF, 0xD8, 0xFF]),
        "gif" => header.starts_with(b"GIF87a") || header.starts_with(b"GIF89a"),
        "webp" => header.len() >= 12 && &header[0..4] == b"RIFF" && &header[8..12] == b"WEBP",
        "mp4" => {
            header.len() >= 12
                && (&header[4..8] == b"ftyp" || header.windows(4).any(|w| w == b"ftyp"))
        }
        "webm" => header.len() >= 4 && header[0..4] == [0x1A, 0x45, 0xDF, 0xA3],
        _ => false,
    };
    if !ok {
        return Err(
            "El archivo seleccionado no coincide con un formato válido (.png, .jpg, .webp, .gif, .mp4 o .webm)."
                .to_string(),
        );
    }
    Ok(())
}

fn normalize_local_asset_path(path: &Path) -> String {
    let raw = path.to_string_lossy();
    if let Some(stripped) = raw.strip_prefix(r"\\?\") {
        if !stripped.starts_with("UNC\\") {
            return stripped.to_string();
        }
    }
    raw.to_string()
}

async fn detect_local_cover(dir: &Path) -> Option<(String, String)> {
    for (ext, kind) in COVER_EXTENSIONS {
        let candidate = dir.join(format!("cover.{ext}"));
        let is_file = fs::metadata(&candidate)
            .await
            .map(|m| m.is_file() && m.len() > 0)
            .unwrap_or(false);
        if is_file {
            return Some((normalize_local_asset_path(&candidate), (*kind).to_string()));
        }
    }
    None
}

async fn remove_all_local_covers(dir: &Path) {
    for (ext, _) in COVER_EXTENSIONS {
        let _ = fs::remove_file(dir.join(format!("cover.{ext}"))).await;
    }
}

async fn validate_cover_source_file(path: &Path) -> Result<(String, &'static str, u64), String> {
    let meta = fs::metadata(path)
        .await
        .map_err(|e| format!("No se pudo leer el archivo seleccionado: {e}"))?;
    if !meta.is_file() || meta.len() == 0 {
        return Err("El archivo de portada seleccionado no es válido o está vacío.".to_string());
    }
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .ok_or_else(|| {
            "Formato no soportado. Usa PNG, JPG, WebP, GIF, MP4 o WebM.".to_string()
        })?;
    let media_type = cover_media_type_for_ext(&ext).ok_or_else(|| {
        "Formato no soportado. Usa PNG, JPG, WebP, GIF, MP4 o WebM.".to_string()
    })?;

    let max_bytes = if media_type == "video" {
        MAX_COVER_VIDEO_BYTES
    } else {
        MAX_COVER_IMAGE_BYTES
    };
    if meta.len() > max_bytes {
        let limit_mb = max_bytes / (1024 * 1024);
        return Err(format!(
            "El archivo supera el límite máximo permitido de {limit_mb} MB."
        ));
    }

    let mut file = fs::File::open(path)
        .await
        .map_err(|e| format!("No se pudo abrir el archivo de portada: {e}"))?;
    let mut header = [0u8; 64];
    let n = file
        .read(&mut header)
        .await
        .map_err(|e| format!("Error verificando encabezado del archivo: {e}"))?;
    validate_cover_magic(&ext, &header[..n])?;

    Ok((ext, media_type, meta.len()))
}

pub struct InstanceState {
    pub lock: Mutex<()>,
}

impl Default for InstanceState {
    fn default() -> Self {
        Self {
            lock: Mutex::new(()),
        }
    }
}

pub fn instances_root(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("No se pudo obtener app_data_dir: {e}"))?;
    Ok(base.join("instances"))
}

pub fn validate_instance_id(id: &str) -> Result<String, String> {
    let parsed = Uuid::parse_str(id).map_err(|_| "ID de instancia inválido.".to_string())?;
    let normalized = parsed.hyphenated().to_string();
    if id != normalized {
        return Err("Formato de UUID de instancia inválido.".to_string());
    }
    Ok(normalized)
}

pub fn instance_dir(app: &AppHandle, id: &str) -> Result<PathBuf, String> {
    let valid_id = validate_instance_id(id)?;
    Ok(instances_root(app)?.join(valid_id))
}

fn validate_version(version: &str) -> Result<String, String> {
    let trimmed = version.trim();
    if trimmed.is_empty() || trimmed.len() > 60 {
        return Err("La versión de Minecraft es obligatoria (máximo 60 caracteres).".to_string());
    }
    if !trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
    {
        return Err("La versión de Minecraft contiene caracteres no permitidos.".to_string());
    }
    Ok(trimmed.to_string())
}

fn validate_icon(icon: Option<String>) -> Result<String, String> {
    let value = icon
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| "block:oak_planks".to_string());
    if value.len() > 48 {
        return Err("Identificador de icono demasiado largo.".to_string());
    }
    Ok(value)
}

fn validate_loader_version(loader_version: Option<String>) -> Result<Option<String>, String> {
    match loader_version {
        None => Ok(None),
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() || trimmed == "recommended" {
                return Ok(None);
            }
            if trimmed.len() > 80
                || !trimmed
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_' | b'+'))
            {
                return Err("Versión de cargador de mods inválida.".to_string());
            }
            Ok(Some(trimmed.to_string()))
        }
    }
}

fn validate_memory_mb(memory_mb: Option<u32>) -> Result<Option<u32>, String> {
    match memory_mb {
        None => Ok(None),
        Some(mb) => {
            let ram = crate::performance::detect_hardware_ram();
            if mb < ram.min_safe_mb {
                return Err(format!(
                    "La memoria mínima permitida por seguridad es {} MB.",
                    ram.min_safe_mb
                ));
            }
            if mb > ram.max_safe_mb {
                return Err(format!(
                    "Por seguridad no se puede asignar más del 75 % de la RAM física ({} MB máx. en este equipo).",
                    ram.max_safe_mb
                ));
            }
            Ok(Some(mb))
        }
    }
}

fn validate_java_path(java_path: Option<String>) -> Result<Option<String>, String> {
    match java_path {
        None => Ok(None),
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            let valid = crate::java::validate_java_binary_path(trimmed)?;
            Ok(Some(valid))
        }
    }
}

fn validate_jvm_args(jvm_args: Option<String>) -> Result<Option<String>, String> {
    match jvm_args {
        None => Ok(None),
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                return Ok(None);
            }
            if trimmed.len() > 2048
                || trimmed.contains('\0')
                || trimmed.contains('\n')
                || trimmed.contains('\r')
            {
                return Err("Los argumentos JVM son inválidos o demasiado largos.".to_string());
            }
            Ok(Some(trimmed.to_string()))
        }
    }
}

pub async fn write_instance_atomic(dir: &Path, instance: &Instance) -> Result<(), String> {
    let mut persisted = instance.clone();
    // El icono y la portada local se resuelven desde disco al leer para mantener instance.json ligero y portable
    persisted.icon_data_url = None;
    persisted.cover_path = None;
    persisted.cover_media_type = None;
    persisted.gallery_cover_path = None;

    let target = dir.join("instance.json");
    let json = serde_json::to_string_pretty(&persisted)
        .map_err(|e| format!("No se pudo serializar instance.json: {e}"))?;
    atomic_write_bytes(&target, json.as_bytes()).await
}

pub async fn read_instance_file(dir: &Path) -> Result<Instance, String> {
    let file_path = dir.join("instance.json");
    let raw = fs::read_to_string(&file_path)
        .await
        .map_err(|e| format!("No se pudo leer instance.json: {e}"))?;
    let mut instance = serde_json::from_str::<Instance>(&raw)
        .map_err(|e| format!("instance.json tiene un formato inválido: {e}"))?;

    let icon_path = dir.join("icon.png");
    let has_icon = fs::metadata(&icon_path)
        .await
        .map(|m| m.is_file())
        .unwrap_or(false);
    if has_icon {
        if let Ok(bytes) = fs::read(&icon_path).await {
            if bytes.len() <= 2 * 1024 * 1024 {
                instance.icon_data_url = Some(format!(
                    "data:image/png;base64,{}",
                    general_purpose::STANDARD.encode(&bytes)
                ));
            }
        }
    } else {
        instance.icon_data_url = None;
    }

    if let Some((local_cover, media_type)) = detect_local_cover(dir).await {
        instance.cover_path = Some(local_cover);
        instance.cover_media_type = Some(media_type);
    } else {
        instance.cover_path = None;
        instance.cover_media_type = None;
    }

    let gallery_cover = dir.join("gallery-cover.webp");
    instance.gallery_cover_path = if fs::try_exists(&gallery_cover).await.unwrap_or(false) {
        Some(gallery_cover.to_string_lossy().into_owned())
    } else { None };
    instance.cover_revision = 0;
    for path in [instance.cover_path.as_deref(), instance.gallery_cover_path.as_deref()].into_iter().flatten() {
        if let Ok(metadata) = fs::metadata(path).await {
            if let Ok(time) = metadata.modified() {
                if let Ok(age) = time.duration_since(std::time::UNIX_EPOCH) {
                    instance.cover_revision = instance.cover_revision.max(age.as_millis() as u64);
                }
            }
        }
    }
    Ok(instance)
}

/// Guarda la URL oficial de portada/galería de un modpack (Modrinth o CurseForge) en `instance.json`.
pub async fn save_instance_cover_url(app: &AppHandle, id: &str, url: &str) {
    save_instance_gallery(app, id, &[url.to_string()]).await;
}

pub async fn save_instance_gallery(app: &AppHandle, id: &str, urls: &[String]) {
    let urls: Vec<String> = urls.iter()
        .filter(|u| validate_https_url(u, ALLOWED_ICON_HOSTS).is_ok())
        .take(24).cloned().collect();
    if urls.is_empty() { return; }
    let Ok(dir) = instance_dir(app, id) else {
        return;
    };
    // Persist the official URLs first so a slow or failed download never loses them.
    {
        let state = app.state::<InstanceState>();
        let _guard = state.lock.lock().await;
        if !fs::try_exists(dir.join("instance.json")).await.unwrap_or(false) {
            return;
        }
        if let Ok(mut inst) = read_instance_file(&dir).await {
            inst.cover_url = urls.first().cloned();
            inst.gallery_urls = urls.clone();
            let _ = write_instance_atomic(&dir, &inst).await;
        }
    }
    // Cache the first native gallery image in the background (never an icon or thumbnail).
    tauri::async_runtime::spawn(async move {
        let Ok(client) = hardened_http_client(20) else { return };
        for url in urls {
            let Ok(bytes) = fetch_bytes_limited(&client, &url, ALLOWED_ICON_HOSTS, 24 * 1024 * 1024).await else {
                continue;
            };
            let Ok(Ok(Some(webp))) =
                tokio::task::spawn_blocking(move || optimize_cover_image(&bytes, true)).await
            else {
                continue;
            };
            let _ = atomic_write_bytes(&dir.join("gallery-cover.webp"), &webp).await;
            break;
        }
    });
}

pub async fn save_instance_icon_bytes(dir: &Path, raw_bytes: Vec<u8>) -> Result<(), String> {
    let clean_png = tokio::task::spawn_blocking(move || sanitize_icon_to_png(&raw_bytes))
        .await
        .map_err(|e| format!("Error procesando imagen: {e}"))??;

    let target = dir.join("icon.png");
    atomic_write_bytes(&target, &clean_png).await
}

/// Descarga y guarda el icono oficial de un modpack (Modrinth o CurseForge) en `instances/<id>/icon.png`.
/// Si la descarga falla, no interrumpe la instalación (se conserva el bloque 3D predeterminado).
pub async fn save_instance_icon_from_url(app: &AppHandle, id: &str, url: &str) {
    let Ok(dir) = instance_dir(app, id) else {
        return;
    };
    let Ok(client) = hardened_http_client(20) else {
        return;
    };
    let Ok(bytes) = fetch_bytes_limited(&client, url, ALLOWED_ICON_HOSTS, 4 * 1024 * 1024).await
    else {
        return;
    };
    let state = app.state::<InstanceState>();
    let _guard = state.lock.lock().await;
    if !fs::try_exists(dir.join("instance.json")).await.unwrap_or(false) {
        return;
    }
    if save_instance_icon_bytes(&dir, bytes).await.is_ok() {
        if let Ok(mut inst) = read_instance_file(&dir).await {
            inst.icon = "custom".to_string();
            let _ = write_instance_atomic(&dir, &inst).await;
        }
    }
}

pub async fn read_all_instances_unlocked(app: &AppHandle) -> Result<Vec<Instance>, String> {
    let root = instances_root(app)?;
    fs::create_dir_all(&root)
        .await
        .map_err(|e| format!("No se pudo crear el directorio de instancias: {e}"))?;

    let mut entries = fs::read_dir(&root)
        .await
        .map_err(|e| format!("No se pudo listar el directorio de instancias: {e}"))?;

    let mut instances = Vec::new();
    while let Some(entry) = entries
        .next_entry()
        .await
        .map_err(|e| format!("Error leyendo entradas de instancias: {e}"))?
    {
        let file_type = match entry.file_type().await {
            Ok(ft) => ft,
            Err(_) => continue,
        };
        if !file_type.is_dir() {
            continue;
        }
        let dir_name = entry.file_name().to_string_lossy().to_string();
        if validate_instance_id(&dir_name).is_err() {
            continue;
        }
        match read_instance_file(&entry.path()).await {
            Ok(instance) if instance.id == dir_name => instances.push(instance),
            Ok(_) => continue,
            Err(_) => continue,
        }
    }

    instances.sort_by_key(|inst| inst.created_at);
    Ok(instances)
}

pub async fn mark_instance_installed(
    app: &AppHandle,
    id: &str,
    installed: bool,
) -> Result<Instance, String> {
    let state = app.state::<InstanceState>();
    let _guard = state.lock.lock().await;
    let dir = instance_dir(app, id)?;
    let mut instance = read_instance_file(&dir).await?;
    instance.installed = installed;
    write_instance_atomic(&dir, &instance).await?;
    Ok(instance)
}

pub async fn touch_instance_last_played(app: &AppHandle, id: &str) -> Result<Instance, String> {
    let state = app.state::<InstanceState>();
    let _guard = state.lock.lock().await;
    let dir = instance_dir(app, id)?;
    let mut instance = read_instance_file(&dir).await?;
    instance.last_played = Some(Utc::now().timestamp_millis());
    write_instance_atomic(&dir, &instance).await?;
    Ok(instance)
}

pub async fn create_instance_internal(
    app: &AppHandle,
    state: &InstanceState,
    payload: CreateInstancePayload,
) -> Result<Instance, String> {
    let version = validate_version(&payload.version)?;
    let mut icon = validate_icon(payload.icon)?;
    let loader_version = validate_loader_version(payload.loader_version)?;
    let memory_mb = validate_memory_mb(payload.memory_mb)?;
    let java_path = validate_java_path(payload.java_path)?;
    let jvm_args = validate_jvm_args(payload.jvm_args)?;

    let trimmed_name = payload.name.trim();
    let name = if trimmed_name.is_empty() {
        format!("{} {}", payload.loader.as_str(), version)
    } else if trimmed_name.chars().count() > 80 {
        trimmed_name.chars().take(80).collect()
    } else {
        trimmed_name.to_string()
    };

    // Validar y sanitizar icono personalizado ANTES de crear directorios en disco (evita carpetas huérfanas)
    let custom_clean_png: Option<Vec<u8>> = if let Some(ref custom_path) = payload.custom_icon_path {
        let p = PathBuf::from(custom_path);
        let meta = fs::metadata(&p)
            .await
            .map_err(|e| format!("No se pudo acceder a la imagen de icono: {e}"))?;
        if !meta.is_file() || meta.len() > 4 * 1024 * 1024 {
            return Err("La imagen seleccionada no es válida o supera los 4 MB.".to_string());
        }
        let raw_bytes = fs::read(&p)
            .await
            .map_err(|e| format!("No se pudo leer la imagen seleccionada: {e}"))?;
        let clean = tokio::task::spawn_blocking(move || sanitize_icon_to_png(&raw_bytes))
            .await
            .map_err(|e| format!("Error procesando imagen: {e}"))??;
        icon = "custom".to_string();
        Some(clean)
    } else {
        None
    };

    let _guard = state.lock.lock().await;
    let id = Uuid::new_v4().to_string();
    let dir = instances_root(app)?.join(&id);

    let setup_result: Result<Instance, String> = async {
        for subdir in ["mods", "resourcepacks", "shaderpacks", "datapacks", "saves"] {
            fs::create_dir_all(dir.join(subdir))
                .await
                .map_err(|e| format!("No se pudo crear subdirectorio {subdir}: {e}"))?;
        }

        if let Some(clean_png) = custom_clean_png {
            atomic_write_bytes(&dir.join("icon.png"), &clean_png).await?;
        }

        let instance = Instance {
            id: id.clone(),
            name,
            icon,
            icon_data_url: None,
            cover_path: None,
            cover_media_type: None,
            cover_url: None,
            gallery_urls: Vec::new(),
            gallery_cover_path: None,
            cover_revision: 0,
            version,
            loader: payload.loader,
            loader_version,
            created_at: Utc::now().timestamp_millis(),
            last_played: None,
            memory_mb,
            java_path,
            jvm_args,
            performance_profile: payload.performance_profile,
            installed: false,
        };

        write_instance_atomic(&dir, &instance).await?;
        read_instance_file(&dir).await
    }
    .await;

    if setup_result.is_err() {
        let _ = fs::remove_dir_all(&dir).await;
    }

    setup_result
}

pub async fn update_instance_loader_internal(
    app: &AppHandle,
    state: &InstanceState,
    id: &str,
    loader: ModLoader,
    loader_version: Option<String>,
) -> Result<Instance, String> {
    let _guard = state.lock.lock().await;
    let dir = instance_dir(app, id)?;
    let mut instance = read_instance_file(&dir).await?;
    instance.loader = loader;
    instance.loader_version = validate_loader_version(loader_version)?;
    instance.installed = false;
    write_instance_atomic(&dir, &instance).await?;
    read_instance_file(&dir).await
}

#[tauri::command]
pub async fn list_instances(
    app: AppHandle,
    state: State<'_, InstanceState>,
) -> Result<Vec<Instance>, String> {
    let _guard = state.lock.lock().await;
    read_all_instances_unlocked(&app).await
}

#[tauri::command]
pub async fn get_instance(
    app: AppHandle,
    state: State<'_, InstanceState>,
    id: String,
) -> Result<Instance, String> {
    let _guard = state.lock.lock().await;
    let dir = instance_dir(&app, &id)?;
    read_instance_file(&dir).await
}

#[tauri::command]
pub async fn create_instance(
    app: AppHandle,
    state: State<'_, InstanceState>,
    payload: CreateInstancePayload,
) -> Result<Instance, String> {
    create_instance_internal(&app, &state, payload).await
}

#[tauri::command]
pub async fn set_instance_custom_icon(
    app: AppHandle,
    state: State<'_, InstanceState>,
    id: String,
    source_path: String,
) -> Result<Instance, String> {
    let _guard = state.lock.lock().await;
    let dir = instance_dir(&app, &id)?;
    let mut instance = read_instance_file(&dir).await?;

    let path = PathBuf::from(&source_path);
    let meta = fs::metadata(&path)
        .await
        .map_err(|e| format!("No se pudo leer la imagen: {e}"))?;
    if !meta.is_file() || meta.len() > 4 * 1024 * 1024 {
        return Err("Selecciona una imagen PNG, JPG o WebP de hasta 4 MB.".to_string());
    }
    let bytes = fs::read(&path)
        .await
        .map_err(|e| format!("Error leyendo la imagen: {e}"))?;

    save_instance_icon_bytes(&dir, bytes).await?;
    instance.icon = "custom".to_string();
    write_instance_atomic(&dir, &instance).await?;
    read_instance_file(&dir).await
}

#[tauri::command]
pub async fn update_instance(
    app: AppHandle,
    state: State<'_, InstanceState>,
    payload: UpdateInstancePayload,
) -> Result<Instance, String> {
    let _guard = state.lock.lock().await;
    let dir = instance_dir(&app, &payload.id)?;
    let mut instance = read_instance_file(&dir).await?;

    if let Some(name) = payload.name {
        let trimmed = name.trim();
        if trimmed.is_empty() || trimmed.chars().count() > 80 {
            return Err("El nombre debe tener entre 1 y 80 caracteres.".to_string());
        }
        instance.name = trimmed.to_string();
    }
    if let Some(icon) = payload.icon {
        let valid = validate_icon(Some(icon))?;
        if valid != "custom" {
            let _ = fs::remove_file(dir.join("icon.png")).await;
        }
        instance.icon = valid;
    }
    if let Some(version) = payload.version {
        let valid = validate_version(&version)?;
        if valid != instance.version {
            instance.version = valid;
            instance.installed = false;
        }
    }
    if let Some(loader) = payload.loader {
        if loader != instance.loader {
            instance.loader = loader;
            instance.installed = false;
        }
    }
    if payload.loader_version.is_some() {
        let next_lv = validate_loader_version(payload.loader_version)?;
        if next_lv != instance.loader_version {
            instance.loader_version = next_lv;
            instance.installed = false;
        }
    }
    if payload.clear_memory_mb == Some(true) {
        instance.memory_mb = None;
    } else if payload.memory_mb.is_some() {
        instance.memory_mb = validate_memory_mb(payload.memory_mb)?;
    }
    if payload.clear_java_path == Some(true) {
        instance.java_path = None;
    } else if payload.java_path.is_some() {
        instance.java_path = validate_java_path(payload.java_path)?;
    }
    if payload.clear_jvm_args == Some(true) {
        instance.jvm_args = None;
    } else if payload.jvm_args.is_some() {
        instance.jvm_args = validate_jvm_args(payload.jvm_args)?;
    }
    if payload.clear_performance_profile == Some(true) {
        instance.performance_profile = None;
    } else if payload.performance_profile.is_some() {
        instance.performance_profile = payload.performance_profile;
    }

    write_instance_atomic(&dir, &instance).await?;
    read_instance_file(&dir).await
}

#[tauri::command]
pub async fn delete_instance(
    app: AppHandle,
    state: State<'_, InstanceState>,
    launcher_state: State<'_, crate::launcher::LauncherState>,
    content_state: State<'_, crate::content::ContentState>,
    id: String,
    delete_files: Option<bool>,
) -> Result<Vec<Instance>, String> {
    let valid_id = validate_instance_id(&id)?;
    {
        let running = launcher_state.running.lock().await;
        if running.contains_key(&valid_id) {
            return Err(
                "No puedes eliminar una instancia mientras Minecraft está en ejecución. Detenla primero."
                    .to_string(),
            );
        }
    }
    {
        let active_installs = content_state.active_installs.lock().await;
        if active_installs.contains(&valid_id) {
            return Err(
                "No puedes eliminar una instancia mientras se está instalando contenido en ella."
                    .to_string(),
            );
        }
    }

    let _guard = state.lock.lock().await;
    let dir = instance_dir(&app, &valid_id)?;
    if !fs::try_exists(&dir).await.unwrap_or(false) {
        return Err("La instancia no existe en disco.".to_string());
    }

    if delete_files.unwrap_or(false) {
        fs::remove_dir_all(&dir)
            .await
            .map_err(|e| format!("No se pudo eliminar la carpeta de la instancia: {e}"))?;
    } else {
        let manifest_path = dir.join("instance.json");
        match fs::remove_file(&manifest_path).await {
            Ok(()) => {}
            Err(err) if err.kind() == std::io::ErrorKind::NotFound => {}
            Err(err) => return Err(format!("No se pudo eliminar instance.json: {err}")),
        }
    }

    read_all_instances_unlocked(&app).await
}

#[tauri::command]
pub async fn open_instance_folder(
    app: AppHandle,
    state: State<'_, InstanceState>,
    id: String,
) -> Result<(), String> {
    let _guard = state.lock.lock().await;
    let dir = instance_dir(&app, &id)?;
    if !fs::try_exists(dir.join("instance.json")).await.unwrap_or(false) {
        return Err("La instancia no existe en disco.".to_string());
    }
    let path_str = dir.to_string_lossy().to_string();
    app.opener()
        .open_path(path_str, None::<&str>)
        .map_err(|e| format!("No se pudo abrir la carpeta de la instancia: {e}"))
}

#[tauri::command]
pub async fn set_instance_custom_cover(
    app: AppHandle,
    state: State<'_, InstanceState>,
    id: String,
    source_path: String,
) -> Result<Instance, String> {
    let valid_id = validate_instance_id(&id)?;
    let src = PathBuf::from(&source_path);
    let (mut ext, media_type, _size) = validate_cover_source_file(&src).await?;
    let optimized = if media_type == "image" {
        let bytes = fs::read(&src).await.map_err(|e| format!("No se pudo leer la portada: {e}"))?;
        tokio::task::spawn_blocking(move || optimize_cover_image(&bytes, false)).await
            .map_err(|e| format!("Error optimizando portada: {e}"))??
    } else { None };
    if optimized.is_some() { ext = "webp".to_string(); }

    let _guard = state.lock.lock().await;
    let dir = instance_dir(&app, &valid_id)?;
    if !fs::try_exists(dir.join("instance.json")).await.unwrap_or(false) {
        return Err("La instancia no existe en disco.".to_string());
    }

    let tmp_path = dir.join(format!("cover.{ext}.{}.tmp", Uuid::new_v4()));
    let copied = if let Some(bytes) = optimized {
        fs::write(&tmp_path, bytes).await.map(|_| ())
    } else { fs::copy(&src, &tmp_path).await.map(|_| ()) };
    if let Err(e) = copied {
        let _ = fs::remove_file(&tmp_path).await;
        return Err(format!("No se pudo copiar la portada a la instancia: {e}"));
    }

    remove_all_local_covers(&dir).await;
    let final_path = dir.join(format!("cover.{ext}"));
    if let Err(e) = fs::rename(&tmp_path, &final_path).await {
        let _ = fs::remove_file(&tmp_path).await;
        return Err(format!("No se pudo guardar la portada en la instancia: {e}"));
    }

    read_instance_file(&dir).await
}

fn optimize_cover_image(bytes: &[u8], gallery: bool) -> Result<Option<Vec<u8>>, String> {
    let reader = image::ImageReader::new(std::io::Cursor::new(bytes))
        .with_guessed_format().map_err(|e| e.to_string())?;
    let (width, height) = reader.into_dimensions().map_err(|e| format!("Imagen inválida: {e}"))?;
    if width < 640 || height < 360 {
        return Err("La portada es demasiado pequeña. Usa una imagen panorámica HD (mínimo 640×360).".into());
    }
    if u64::from(width) * u64::from(height) > 40_000_000 {
        return Err("La portada supera el límite de 40 megapíxeles.".into());
    }
    let image = image::load_from_memory(bytes).map_err(|e| format!("Imagen corrupta: {e}"))?;
    if !gallery && width <= 1920 && height <= 1080 { return Ok(None); }
    let resized = image.resize(1920, 1080, image::imageops::FilterType::Lanczos3).to_rgba8();
    let encoded = webp::Encoder::from_rgba(resized.as_raw(), resized.width(), resized.height()).encode(88.0);
    Ok(Some(encoded.to_vec()))
}

#[tauri::command]
pub async fn clear_instance_custom_cover(
    app: AppHandle,
    state: State<'_, InstanceState>,
    id: String,
) -> Result<Instance, String> {
    let _guard = state.lock.lock().await;
    let dir = instance_dir(&app, &id)?;
    if !fs::try_exists(dir.join("instance.json")).await.unwrap_or(false) {
        return Err("La instancia no existe en disco.".to_string());
    }
    remove_all_local_covers(&dir).await;
    read_instance_file(&dir).await
}

fn backgrounds_root(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("No se pudo obtener app_data_dir: {e}"))?;
    Ok(base.join("backgrounds"))
}

fn sanitize_bg_stem(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | ' ') {
                c
            } else {
                '_'
            }
        })
        .collect::<String>()
        .trim()
        .chars()
        .take(48)
        .collect();
    if cleaned.is_empty() {
        "fondo".to_string()
    } else {
        cleaned.replace(' ', "_")
    }
}

async fn read_home_backgrounds_dir(root: &Path) -> Result<Vec<HomeBackgroundItem>, String> {
    fs::create_dir_all(root)
        .await
        .map_err(|e| format!("No se pudo crear la carpeta de fondos: {e}"))?;

    let mut entries = fs::read_dir(root)
        .await
        .map_err(|e| format!("No se pudo leer la carpeta de fondos: {e}"))?;
    let mut items = Vec::new();

    while let Some(entry) = entries
        .next_entry()
        .await
        .map_err(|e| format!("Error listando fondos: {e}"))?
    {
        let path = entry.path();
        let meta = match entry.metadata().await {
            Ok(m) if m.is_file() && m.len() > 0 => m,
            _ => continue,
        };
        let Some(ext) = path
            .extension()
            .and_then(|s| s.to_str())
            .map(|s| s.to_ascii_lowercase())
        else {
            continue;
        };
        let Some(media_type) = cover_media_type_for_ext(&ext) else {
            continue;
        };
        let file_name = entry.file_name().to_string_lossy().to_string();
        let stem = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or(&file_name);
        let display_name = stem
            .split_once("__")
            .map(|(_, rest)| rest)
            .unwrap_or(stem)
            .replace('_', " ");
        let created_at = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(0);

        items.push(HomeBackgroundItem {
            id: file_name.clone(),
            name: display_name,
            file_name,
            file_path: normalize_local_asset_path(&path),
            media_type: media_type.to_string(),
            size_bytes: meta.len(),
            created_at,
        });
    }

    items.sort_by(|a, b| b.created_at.cmp(&a.created_at));
    Ok(items)
}

#[tauri::command]
pub async fn list_home_backgrounds(app: AppHandle) -> Result<Vec<HomeBackgroundItem>, String> {
    let root = backgrounds_root(&app)?;
    read_home_backgrounds_dir(&root).await
}

#[tauri::command]
pub async fn add_home_background(
    app: AppHandle,
    source_path: String,
) -> Result<HomeBackgroundItem, String> {
    let src = PathBuf::from(&source_path);
    let (ext, media_type, size_bytes) = validate_cover_source_file(&src).await?;
    let root = backgrounds_root(&app)?;
    fs::create_dir_all(&root)
        .await
        .map_err(|e| format!("No se pudo crear la carpeta de fondos: {e}"))?;

    let raw_stem = src
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("fondo");
    let safe_stem = sanitize_bg_stem(raw_stem);
    let uuid_simple = Uuid::new_v4().simple().to_string();
    let short_id = &uuid_simple[..8];
    let file_name = format!("{short_id}__{safe_stem}.{ext}");
    let dest = root.join(&file_name);

    fs::copy(&src, &dest)
        .await
        .map_err(|e| format!("No se pudo guardar el fondo en la biblioteca: {e}"))?;

    Ok(HomeBackgroundItem {
        id: file_name.clone(),
        name: safe_stem.replace('_', " "),
        file_name,
        file_path: normalize_local_asset_path(&dest),
        media_type: media_type.to_string(),
        size_bytes,
        created_at: Utc::now().timestamp_millis(),
    })
}

#[tauri::command]
pub async fn delete_home_background(
    app: AppHandle,
    file_name: String,
) -> Result<Vec<HomeBackgroundItem>, String> {
    if file_name.is_empty()
        || file_name.len() > 160
        || file_name.contains('/')
        || file_name.contains('\\')
        || file_name.contains("..")
    {
        return Err("Nombre de fondo inválido.".to_string());
    }
    let root = backgrounds_root(&app)?;
    let target = root.join(&file_name);
    if fs::try_exists(&target).await.unwrap_or(false) {
        fs::remove_file(&target)
            .await
            .map_err(|e| format!("No se pudo eliminar el fondo: {e}"))?;
    }
    read_home_backgrounds_dir(&root).await
}

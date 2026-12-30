use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use chrono::Utc;
use futures_util::future::join_all;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::fs;
use tokio::sync::{Mutex, Semaphore};
use uuid::Uuid;

use crate::downloader;
use crate::instances::{self, InstanceState};
use crate::launcher::LauncherState;
pub mod emsp;
pub mod sharing;
pub mod viscoland;
use crate::models::{CreateInstancePayload, InstallProgressEvent, Instance, ModLoader};
use crate::security::{
    atomic_write_bytes, fetch_bytes_limited, fetch_bytes_public_https, hardened_http_client,
    is_reserved_instance_path, safe_relative_path, validate_https_url, validate_public_https_url,
    verify_bytes_hash, ALLOWED_MODRINTH_HOSTS,
};

const MODRINTH_API: &str = "https://api.modrinth.com/v2";
const MAX_JSON_BYTES: usize = 16 * 1024 * 1024;
const MAX_FILE_BYTES: usize = 512 * 1024 * 1024;
const MAX_OVERRIDES_BYTES: u64 = 1024 * 1024 * 1024; // 1 GB para modpacks grandes (Prominence, ATM, BMC)
const MAX_TOTAL_INSTALL_BYTES: usize = 2 * 1024 * 1024 * 1024;
const MAX_FILES_PER_INSTALL: usize = 10_000;
const TRACKING_FILE_NAME: &str = "orbit-modpack-tracking.json";
const TRACKING_SCHEMA: u32 = 1;
const MAX_EXPORT_FILES: usize = 20_000;
const MAX_EXPORT_BYTES: u64 = 8 * 1024 * 1024 * 1024;
const EXPORT_TOP_LEVEL_DIRS: &[&str] = &[
    "mods",
    "config",
    "defaultconfigs",
    "resourcepacks",
    "shaderpacks",
    "datapacks",
    "kubejs",
    "scripts",
];

pub struct ContentState {
    pub active_installs: Mutex<HashSet<String>>,
}

impl Default for ContentState {
    fn default() -> Self {
        Self {
            active_installs: Mutex::new(HashSet::new()),
        }
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentSearchQuery {
    #[serde(default)]
    pub any_versions: Vec<String>,
    pub query: String,
    pub project_type: String,
    pub version: String,
    pub loader: String,
    pub offset: u32,
    pub limit: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModrinthHit {
    #[serde(default)]
    pub versions: Vec<String>,
    pub project_id: String,
    pub title: String,
    pub description: String,
    pub icon_url: Option<String>,
    pub downloads: u64,
    pub author: String,
    pub project_type: String,
    pub featured_gallery: Option<String>,
    #[serde(default)]
    pub gallery: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModrinthSearchResult {
    pub hits: Vec<ModrinthHit>,
    pub total_hits: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModrinthProjectCompatibility {
    pub project_id: String,
    pub title: String,
    pub project_type: String,
    pub supported_loaders: Vec<ModLoader>,
    pub game_versions: Vec<String>,
    pub recommended_loader: Option<ModLoader>,
    pub recommended_game_version: Option<String>,
    pub latest_version_id: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallContentRequest {
    pub project_id: String,
    pub instance_id: String,
    pub version: String,
    pub loader: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InstallContentResult {
    pub message: String,
    pub files_installed: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ModpackInstallResult {
    pub instance: Instance,
    pub files_installed: usize,
    pub message: String,
}

fn default_tracking_schema() -> u32 {
    TRACKING_SCHEMA
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModpackTrackingInfo {
    #[serde(default = "default_tracking_schema")]
    pub schema: u32,
    #[serde(default)]
    pub instance_id: String,
    /// "localFile" (archivo .mrpack compartido por un amigo), "modrinth" o "emsp".
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub source_path: Option<String>,
    /// URL del manifiesto EMSP que se consulta para actualizar la instancia.
    #[serde(default)]
    pub source_url: Option<String>,
    #[serde(default)]
    pub source_hash: Option<String>,
    #[serde(default)]
    pub source_size: u64,
    #[serde(default)]
    pub source_modified_ms: i64,
    #[serde(default)]
    pub project_id: Option<String>,
    #[serde(default)]
    pub version_id: Option<String>,
    #[serde(default)]
    pub version_name: Option<String>,
    #[serde(default)]
    pub version_number: Option<String>,
    #[serde(default)]
    pub auto_update: bool,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub last_checked_at: Option<i64>,
    #[serde(default)]
    pub last_updated_at: Option<i64>,
    #[serde(default)]
    pub managed_files: Vec<String>,
}

enum InitialTrackSource {
    LocalFile {
        path: String,
        hash: String,
        size: u64,
        modified_ms: i64,
    },
    Modrinth {
        project_id: String,
        version_id: String,
        version_name: String,
        version_number: String,
    },
    Emsp {
        manifest_url: String,
        manifest_hash: String,
        version: Option<String>,
    },
}

fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

fn file_modified_ms(meta: &std::fs::Metadata) -> i64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn rel_path_key(path: &Path) -> String {
    path.to_string_lossy().replace('\\', "/")
}

fn normalize_loader_dep_value(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.eq_ignore_ascii_case("recommended") {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn validate_loader_dep_value(value: &Option<String>) -> Result<(), String> {
    if let Some(raw) = value {
        if raw.len() > 80
            || !raw
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_' | b'+'))
        {
            return Err("Versión de cargador de mods inválida en el modpack.".to_string());
        }
    }
    Ok(())
}

fn tracking_source_is_valid(info: &ModpackTrackingInfo) -> bool {
    match info.source.as_str() {
        "localFile" => info.source_path.is_some(),
        "modrinth" => info.project_id.is_some(),
        "emsp" => info.source_url.is_some() && info.source_hash.is_some(),
        _ => false,
    }
}

async fn read_instance_tracking(dir: &Path, instance_id: &str) -> Option<ModpackTrackingInfo> {
    let raw = fs::read(dir.join(TRACKING_FILE_NAME)).await.ok()?;
    let mut info: ModpackTrackingInfo = serde_json::from_slice(&raw).ok()?;
    if !tracking_source_is_valid(&info) {
        return None;
    }
    if info.instance_id.is_empty() {
        info.instance_id = instance_id.to_string();
    }
    if info.schema == 0 {
        info.schema = TRACKING_SCHEMA;
    }
    Some(info)
}

async fn write_instance_tracking(dir: &Path, info: &ModpackTrackingInfo) -> Result<(), String> {
    let bytes = serde_json::to_vec_pretty(info).map_err(|e| e.to_string())?;
    atomic_write_bytes(&dir.join(TRACKING_FILE_NAME), &bytes)
        .await
        .map_err(|e| format!("Error guardando el seguimiento del modpack: {e}"))
}

async fn require_existing_instance_dir(
    app: &AppHandle,
    instance_id: &str,
) -> Result<(String, PathBuf), String> {
    let valid_id = instances::validate_instance_id(instance_id)?;
    let dir = instances::instance_dir(app, &valid_id)?;
    if !fs::try_exists(dir.join("instance.json"))
        .await
        .unwrap_or(false)
    {
        return Err("La instancia seleccionada no existe en disco.".to_string());
    }
    Ok((valid_id, dir))
}

fn initial_tracking(
    instance_id: &str,
    source: &InitialTrackSource,
    version_label: Option<String>,
    managed_files: Vec<String>,
) -> ModpackTrackingInfo {
    let now = Utc::now().timestamp_millis();
    match source {
        InitialTrackSource::LocalFile {
            path,
            hash,
            size,
            modified_ms,
        } => {
            let fallback_name = Path::new(path)
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("modpack.mrpack")
                .to_string();
            ModpackTrackingInfo {
                schema: TRACKING_SCHEMA,
                instance_id: instance_id.to_string(),
                source: "localFile".to_string(),
                source_path: Some(path.clone()),
                source_url: None,
                source_hash: Some(hash.clone()),
                source_size: *size,
                source_modified_ms: *modified_ms,
                project_id: None,
                version_id: None,
                version_name: Some(version_label.unwrap_or(fallback_name)),
                version_number: None,
                auto_update: false,
                created_at: now,
                last_checked_at: Some(now),
                last_updated_at: None,
                managed_files,
            }
        }
        InitialTrackSource::Modrinth {
            project_id,
            version_id,
            version_name,
            version_number,
        } => ModpackTrackingInfo {
            schema: TRACKING_SCHEMA,
            instance_id: instance_id.to_string(),
            source: "modrinth".to_string(),
            source_path: None,
            source_url: None,
            source_hash: None,
            source_size: 0,
            source_modified_ms: 0,
            project_id: Some(project_id.clone()),
            version_id: Some(version_id.clone()),
            version_name: Some(version_name.clone()),
            version_number: Some(version_number.clone()),
            auto_update: false,
            created_at: now,
            last_checked_at: None,
            last_updated_at: None,
            managed_files,
        },
        InitialTrackSource::Emsp {
            manifest_url,
            manifest_hash,
            version,
        } => ModpackTrackingInfo {
            schema: TRACKING_SCHEMA,
            instance_id: instance_id.to_string(),
            source: "emsp".to_string(),
            source_path: None,
            source_url: Some(manifest_url.clone()),
            source_hash: Some(manifest_hash.clone()),
            source_size: 0,
            source_modified_ms: 0,
            project_id: None,
            version_id: None,
            version_name: version_label,
            version_number: version.clone(),
            auto_update: false,
            created_at: now,
            last_checked_at: Some(now),
            last_updated_at: None,
            managed_files,
        },
    }
}

#[derive(Debug, Deserialize)]
struct ModrinthProjectGallery {
    url: String,
    #[serde(default)]
    raw_url: Option<String>,
    #[serde(default)]
    featured: bool,
}

#[derive(Debug, Deserialize)]
struct ModrinthProject {
    title: String,
    project_type: String,
    icon_url: Option<String>,
    #[serde(default)]
    loaders: Vec<String>,
    #[serde(default)]
    game_versions: Vec<String>,
    #[serde(default)]
    gallery: Vec<ModrinthProjectGallery>,
}

fn modrinth_gallery_urls(gallery: &[ModrinthProjectGallery]) -> Vec<String> {
    let mut items: Vec<_> = gallery.iter().collect();
    items.sort_by_key(|item| !item.featured);
    let mut urls = Vec::new();
    for item in items {
        let url = item
            .raw_url
            .as_deref()
            .filter(|u| u.starts_with("https://"))
            .or_else(|| {
                item.url
                    .starts_with("https://")
                    .then_some(item.url.as_str())
            });
        if let Some(url) = url {
            if !urls.iter().any(|u| u == url) {
                urls.push(url.to_string());
            }
        }
    }
    urls
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectVersionOption {
    pub id: String,
    pub name: String,
    pub version_number: String,
    pub game_versions: Vec<String>,
    pub loaders: Vec<String>,
    pub channel: String,
    pub published_at: String,
}

#[derive(Debug, Deserialize)]
struct ModrinthVersion {
    id: String,
    project_id: String,
    #[serde(default)]
    name: String,
    #[serde(default)]
    version_number: String,
    #[serde(default)]
    version_type: String,
    #[serde(default)]
    date_published: String,
    game_versions: Vec<String>,
    loaders: Vec<String>,
    #[serde(default)]
    dependencies: Vec<ModrinthDependency>,
    files: Vec<ModrinthFile>,
}

#[derive(Debug, Deserialize)]
struct ModrinthDependency {
    dependency_type: String,
    version_id: Option<String>,
    project_id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct ModrinthFile {
    url: String,
    filename: String,
    #[serde(default)]
    primary: bool,
    hashes: ModrinthHashes,
}

#[derive(Debug, Deserialize)]
struct ModrinthHashes {
    sha512: Option<String>,
    sha1: Option<String>,
}

#[derive(Debug, Deserialize)]
struct MrpackIndex {
    #[serde(rename = "formatVersion")]
    format_version: u32,
    game: String,
    #[serde(default)]
    name: Option<String>,
    dependencies: HashMap<String, String>,
    files: Vec<MrpackFile>,
}

#[derive(Debug, Deserialize)]
struct MrpackFile {
    path: String,
    hashes: ModrinthHashes,
    downloads: Vec<String>,
    env: Option<MrpackEnv>,
}

#[derive(Debug, Deserialize)]
struct MrpackEnv {
    client: Option<String>,
}

fn validate_modrinth_id(value: &str) -> Result<String, String> {
    if value.len() != 8 || !value.bytes().all(|b| b.is_ascii_alphanumeric()) {
        return Err(format!("ID de Modrinth inválido: {value}"));
    }
    Ok(value.to_string())
}

fn validate_mc_version(value: &str) -> Result<(), String> {
    if value.is_empty()
        || value.len() > 40
        || !value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
    {
        return Err("Versión de Minecraft inválida.".to_string());
    }
    Ok(())
}

fn validate_filename(name: &str, expected_ext: &str) -> Result<(), String> {
    if name.is_empty()
        || name.len() > 240
        || !name.to_ascii_lowercase().ends_with(expected_ext)
        || name.contains('/')
        || name.contains('\\')
        || name.contains("..")
        || name
            .chars()
            .any(|c| (c as u32) < 0x20 || matches!(c, '<' | '>' | ':' | '"' | '|' | '?' | '*'))
    {
        return Err(format!("Nombre de archivo inválido: {name}"));
    }
    safe_relative_path(name)?;
    Ok(())
}

fn parse_loader_slug(slug: &str) -> Option<ModLoader> {
    match slug.to_ascii_lowercase().as_str() {
        "fabric" | "fabric-loader" => Some(ModLoader::Fabric),
        "forge" => Some(ModLoader::Forge),
        "neoforge" => Some(ModLoader::NeoForge),
        "quilt" | "quilt-loader" => Some(ModLoader::Quilt),
        "vanilla" => Some(ModLoader::Vanilla),
        _ => None,
    }
}

fn pick_icon_for_loader(loader: ModLoader) -> &'static str {
    match loader {
        ModLoader::Fabric => "block:crafting_table",
        ModLoader::Forge => "block:diamond",
        ModLoader::NeoForge => "block:obsidian",
        ModLoader::Quilt => "block:bricks",
        ModLoader::Vanilla => "block:grass",
    }
}

fn emit_modpack_progress(
    app: &AppHandle,
    instance_id: &str,
    status: &str,
    phase: &str,
    percent: u8,
    current_file: &str,
    error: Option<String>,
) {
    let _ = app.emit(
        "install-progress",
        InstallProgressEvent {
            instance_id: instance_id.to_string(),
            status: status.to_string(),
            phase: phase.to_string(),
            percent: percent.min(100),
            current_file: current_file.to_string(),
            error,
        },
    );
}

async fn fetch_modrinth_json<T: serde::de::DeserializeOwned>(
    client: &reqwest::Client,
    url: &str,
) -> Result<T, String> {
    let bytes = fetch_bytes_limited(client, url, &["api.modrinth.com"], MAX_JSON_BYTES).await?;
    serde_json::from_slice::<T>(&bytes).map_err(|e| format!("Respuesta de Modrinth inválida: {e}"))
}

#[tauri::command]
pub async fn search_modrinth(query: ContentSearchQuery) -> Result<ModrinthSearchResult, String> {
    if query.query.len() > 200 || query.offset > 10_000 {
        return Err("Parámetros de búsqueda inválidos.".to_string());
    }
    let normalized_type = match query.project_type.as_str() {
        "modpack" | "mod" | "resourcepack" | "shader" | "datapack" => query.project_type.as_str(),
        "world" => "modpack",
        _ => return Err("Tipo de contenido no soportado.".to_string()),
    };

    let mut facets: Vec<Vec<String>> = vec![vec![format!("project_type:{normalized_type}")]];
    if !query.any_versions.is_empty() {
        if query.any_versions.len() > 32 {
            return Err("Demasiadas versiones en una consulta.".into());
        }
        let mut group = Vec::new();
        for version in &query.any_versions {
            validate_mc_version(version)?;
            group.push(format!("versions:{version}"));
        }
        facets.push(group);
    }
    if !query.version.trim().is_empty() {
        validate_mc_version(query.version.trim())?;
        facets.push(vec![format!("versions:{}", query.version.trim())]);
    }
    if !query.loader.trim().is_empty() {
        let lower = query.loader.trim().to_ascii_lowercase();
        if !matches!(lower.as_str(), "fabric" | "forge" | "neoforge" | "quilt") {
            return Err("Filtro de cargador inválido.".to_string());
        }
        facets.push(vec![format!("categories:{lower}")]);
    }

    let limit = query.limit.unwrap_or(12).clamp(1, 24);
    let facets_json = serde_json::to_string(&facets).map_err(|e| e.to_string())?;
    let mut url = url::Url::parse(&format!("{MODRINTH_API}/search")).map_err(|e| e.to_string())?;
    url.query_pairs_mut()
        .append_pair("query", &query.query)
        .append_pair("facets", &facets_json)
        .append_pair("limit", &limit.to_string())
        .append_pair("offset", &query.offset.to_string())
        .append_pair("index", "relevance");

    let client = hardened_http_client(30)?;
    let mut result: ModrinthSearchResult = fetch_modrinth_json(&client, url.as_str()).await?;
    for hit in &mut result.hits {
        hit.gallery.retain(|u| u.starts_with("https://"));
        let has_valid_featured = hit
            .featured_gallery
            .as_deref()
            .map(|u| u.starts_with("https://"))
            .unwrap_or(false);
        if !has_valid_featured {
            hit.featured_gallery = hit.gallery.first().cloned();
        }
    }
    Ok(result)
}

#[tauri::command]
pub async fn list_modrinth_versions(
    project_id: String,
) -> Result<Vec<ProjectVersionOption>, String> {
    let valid_pid = validate_modrinth_id(&project_id)?;
    let client = hardened_http_client(30)?;
    let versions: Vec<ModrinthVersion> = fetch_modrinth_json(
        &client,
        &format!("{MODRINTH_API}/project/{valid_pid}/version"),
    )
    .await?;

    Ok(versions
        .into_iter()
        .map(|v| ProjectVersionOption {
            id: v.id,
            name: if v.name.trim().is_empty() {
                v.version_number.clone()
            } else {
                v.name
            },
            version_number: v.version_number,
            game_versions: v.game_versions,
            loaders: v.loaders,
            channel: if v.version_type.is_empty() {
                "release".to_string()
            } else {
                v.version_type
            },
            published_at: v.date_published,
        })
        .collect())
}

#[tauri::command]
pub async fn inspect_modrinth_project(
    project_id: String,
) -> Result<ModrinthProjectCompatibility, String> {
    let valid_pid = validate_modrinth_id(&project_id)?;
    let client = hardened_http_client(30)?;
    let project: ModrinthProject =
        fetch_modrinth_json(&client, &format!("{MODRINTH_API}/project/{valid_pid}")).await?;
    let versions: Vec<ModrinthVersion> = fetch_modrinth_json(
        &client,
        &format!("{MODRINTH_API}/project/{valid_pid}/version"),
    )
    .await?;

    let mut loader_set: Vec<ModLoader> = Vec::new();
    for slug in &project.loaders {
        if let Some(ld) = parse_loader_slug(slug) {
            if ld != ModLoader::Vanilla && !loader_set.contains(&ld) {
                loader_set.push(ld);
            }
        }
    }
    if loader_set.is_empty() {
        for v in &versions {
            for slug in &v.loaders {
                if let Some(ld) = parse_loader_slug(slug) {
                    if ld != ModLoader::Vanilla && !loader_set.contains(&ld) {
                        loader_set.push(ld);
                    }
                }
            }
        }
    }

    let latest = versions.first();
    let recommended_loader = latest
        .and_then(|v| {
            v.loaders
                .iter()
                .filter_map(|s| parse_loader_slug(s))
                .find(|l| *l != ModLoader::Vanilla)
        })
        .or_else(|| loader_set.first().copied());

    let recommended_game_version = latest
        .and_then(|v| v.game_versions.first().cloned())
        .or_else(|| project.game_versions.last().cloned());

    let mut game_versions = project.game_versions;
    game_versions.reverse();

    Ok(ModrinthProjectCompatibility {
        project_id: valid_pid,
        title: project.title,
        project_type: project.project_type,
        supported_loaders: loader_set,
        game_versions,
        recommended_loader,
        recommended_game_version,
        latest_version_id: latest.map(|v| v.id.clone()),
    })
}

/// Instala automáticamente un Modpack (.mrpack) de Modrinth:
/// 1. Descarga el .mrpack desde cdn.modrinth.com verificando su hash SHA-512/SHA-1.
/// 2. Lee `modrinth.index.json` para extraer versión exacta de Minecraft y cargador.
/// 3. Crea automáticamente una nueva instancia en `instances/<uuid>/instance.json`.
/// 4. Descarga en paralelo los archivos en `files[]` con verificación SHA-512/SHA-1 y copia `overrides/` + `client-overrides/`.
/// 5. Ejecuta el instalador de Minecraft + Loader para dejarla 100% lista para jugar.
#[tauri::command]
pub async fn install_modrinth_modpack(
    app: AppHandle,
    instance_state: State<'_, InstanceState>,
    content_state: State<'_, ContentState>,
    project_id: String,
    version_id: Option<String>,
    java_path: Option<String>,
) -> Result<ModpackInstallResult, String> {
    let valid_pid = validate_modrinth_id(&project_id)?;
    let client = hardened_http_client(120)?;

    let project: ModrinthProject =
        fetch_modrinth_json(&client, &format!("{MODRINTH_API}/project/{valid_pid}")).await?;
    if project.project_type != "modpack" {
        return Err("El proyecto seleccionado no es un modpack (.mrpack).".to_string());
    }

    let version: ModrinthVersion = if let Some(ref vid) = version_id {
        let clean_vid = validate_modrinth_id(vid)?;
        fetch_modrinth_json(&client, &format!("{MODRINTH_API}/version/{clean_vid}")).await?
    } else {
        let versions: Vec<ModrinthVersion> = fetch_modrinth_json(
            &client,
            &format!("{MODRINTH_API}/project/{valid_pid}/version"),
        )
        .await?;
        versions.into_iter().next().ok_or_else(|| {
            "Este modpack no tiene versiones disponibles para descargar.".to_string()
        })?
    };

    if version.project_id != valid_pid {
        return Err("La versión no coincide con el modpack solicitado.".to_string());
    }

    let version_label = if version.name.trim().is_empty() {
        version.version_number.clone()
    } else {
        version.name.clone()
    };
    let track_source = InitialTrackSource::Modrinth {
        project_id: valid_pid.clone(),
        version_id: version.id.clone(),
        version_name: version_label,
        version_number: version.version_number.clone(),
    };

    let (_filename, mrpack_bytes) =
        download_modrinth_artifact(&client, &version, ".mrpack").await?;

    let gallery_urls = modrinth_gallery_urls(&project.gallery);

    install_mrpack_bytes_into_new_instance(
        &app,
        &instance_state,
        &content_state,
        &client,
        mrpack_bytes,
        Some(project.title),
        project.icon_url,
        gallery_urls,
        track_source,
        java_path.as_deref(),
    )
    .await
}

/// Importa un archivo `.mrpack` local desde disco creando automáticamente su instancia lista para jugar.
#[tauri::command]
pub async fn import_local_mrpack(
    app: AppHandle,
    instance_state: State<'_, InstanceState>,
    content_state: State<'_, ContentState>,
    mrpack_path: String,
    java_path: Option<String>,
) -> Result<ModpackInstallResult, String> {
    let path = PathBuf::from(&mrpack_path);
    let meta = fs::metadata(&path)
        .await
        .map_err(|e| format!("No se pudo leer el archivo .mrpack: {e}"))?;
    if !meta.is_file() || meta.len() > MAX_FILE_BYTES as u64 {
        return Err("El archivo .mrpack no es válido o supera los 512 MB.".to_string());
    }
    let mrpack_bytes = fs::read(&path)
        .await
        .map_err(|e| format!("Error leyendo .mrpack: {e}"))?;
    let fallback_name = path
        .file_stem()
        .and_then(|s| s.to_str())
        .map(|s| s.to_string());
    let source_hash = sha256_hex(&mrpack_bytes);
    let source_size = mrpack_bytes.len() as u64;
    let source_modified_ms = file_modified_ms(&meta);
    let absolute_path = std::fs::canonicalize(&path)
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|_| path.to_string_lossy().to_string());
    let clean_path = absolute_path
        .strip_prefix(r"\\?\UNC\")
        .map(|p| format!(r"\\{p}"))
        .unwrap_or_else(|| {
            absolute_path
                .strip_prefix(r"\\?\")
                .unwrap_or(&absolute_path)
                .to_string()
        });
    let track_source = InitialTrackSource::LocalFile {
        path: clean_path,
        hash: source_hash,
        size: source_size,
        modified_ms: source_modified_ms,
    };
    let client = hardened_http_client(120)?;

    install_mrpack_bytes_into_new_instance(
        &app,
        &instance_state,
        &content_state,
        &client,
        mrpack_bytes,
        fallback_name,
        None,
        Vec::new(),
        track_source,
        java_path.as_deref(),
    )
    .await
}

#[allow(clippy::too_many_arguments)]
async fn install_mrpack_bytes_into_new_instance(
    app: &AppHandle,
    instance_state: &InstanceState,
    content_state: &ContentState,
    client: &reqwest::Client,
    mrpack_bytes: Vec<u8>,
    title_override: Option<String>,
    icon_url: Option<String>,
    gallery_urls: Vec<String>,
    track_source: InitialTrackSource,
    java_path: Option<&str>,
) -> Result<ModpackInstallResult, String> {
    let modrinth_meta: Option<(String, String)> = match &track_source {
        InitialTrackSource::Modrinth {
            project_id,
            version_id,
            ..
        } => Some((project_id.clone(), version_id.clone())),
        InitialTrackSource::LocalFile { .. } | InitialTrackSource::Emsp { .. } => None,
    };
    let mrpack_arc = Arc::new(mrpack_bytes);
    let mrpack_for_index = mrpack_arc.clone();
    let index = tokio::task::spawn_blocking(move || read_mrpack_index(&mrpack_for_index))
        .await
        .map_err(|e| format!("Error leyendo índice del .mrpack: {e}"))??;

    if index.format_version != 1
        || index.game != "minecraft"
        || index.files.len() > MAX_FILES_PER_INSTALL
    {
        return Err("El archivo .mrpack tiene un formato incompatible.".to_string());
    }

    let mc_version = index
        .dependencies
        .get("minecraft")
        .cloned()
        .ok_or_else(|| "El modpack no especifica una versión de Minecraft.".to_string())?;
    validate_mc_version(&mc_version)?;

    let mut loader = ModLoader::Vanilla;
    let mut loader_version: Option<String> = None;
    for (dep_key, dep_val) in &index.dependencies {
        if dep_key == "minecraft" {
            continue;
        }
        if let Some(parsed_loader) = parse_loader_slug(dep_key) {
            loader = parsed_loader;
            loader_version = Some(dep_val.clone());
            break;
        }
    }

    let instance_name = title_override
        .or_else(|| index.name.clone())
        .unwrap_or_else(|| format!("{} {}", loader.as_str(), mc_version));

    let created = instances::create_instance_internal(
        app,
        instance_state,
        CreateInstancePayload {
            name: instance_name,
            icon: Some(pick_icon_for_loader(loader).to_string()),
            custom_icon_path: None,
            version: mc_version.clone(),
            loader,
            loader_version: loader_version.clone(),
            memory_mb: None,
            java_path: None,
            jvm_args: None,
            performance_profile: None,
        },
    )
    .await?;

    // Guardar la foto oficial del modpack como icono y la imagen destacada de galería como portada Hero
    if let Some(ref url) = icon_url {
        instances::save_instance_icon_from_url(app, &created.id, url).await;
    }
    instances::save_instance_gallery(app, &created.id, &gallery_urls).await;

    let _ = app.emit("instances-changed", ());
    emit_modpack_progress(
        app,
        &created.id,
        "installing",
        &format!("Preparando modpack ({} {})", loader.as_str(), mc_version),
        3,
        "modrinth.index.json",
        None,
    );

    {
        let mut active = content_state.active_installs.lock().await;
        active.insert(created.id.clone());
    }

    let instance_dir = instances::instance_dir(app, &created.id)?;

    let install_result: Result<usize, String> = async {
        let managed_files = unpack_client(
            app,
            &created,
            client,
            &index,
            mrpack_arc,
            instance_dir.clone(),
        )
        .await?;
        let written_count = managed_files.len();
        let meta = serde_json::json!({
            "projectId": modrinth_meta.as_ref().map(|m| m.0.as_str()),
            "versionId": modrinth_meta.as_ref().map(|m| m.1.as_str()),
            "dependencies": index.dependencies,
        });
        atomic_write_bytes(
            &instance_dir.join("orbit-modpack.json"),
            meta.to_string().as_bytes(),
        )
        .await?;
        let tracking = initial_tracking(
            &created.id,
            &track_source,
            index.name.clone(),
            managed_files,
        );
        downloader::install_instance_internal(
            app,
            &created.id,
            &mc_version,
            loader.as_str(),
            loader_version.as_deref(),
            java_path,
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
    finish_install(app, created, instance_dir, install_result).await
}

fn mrpack_entry_needed_on_client(entry: &MrpackFile) -> bool {
    !entry
        .env
        .as_ref()
        .and_then(|env| env.client.as_deref())
        .is_some_and(|client| client.eq_ignore_ascii_case("unsupported"))
}

fn pick_mrpack_download_url(entry: &MrpackFile) -> Result<String, String> {
    let url = entry
        .downloads
        .iter()
        .find(|u| validate_https_url(u, &["cdn.modrinth.com"]).is_ok())
        .or_else(|| {
            entry
                .downloads
                .iter()
                .find(|u| validate_https_url(u, ALLOWED_MODRINTH_HOSTS).is_ok())
        })
        .or_else(|| {
            entry
                .downloads
                .iter()
                .find(|u| validate_public_https_url(u).is_ok())
        })
        .ok_or_else(|| {
            format!(
                "Archivo del modpack sin URL de descarga HTTPS pública válida: {}",
                entry.path
            )
        })?;
    Ok(url.clone())
}

async fn unpack_client(
    app: &AppHandle,
    created: &Instance,
    client: &reqwest::Client,
    index: &MrpackIndex,
    mrpack_arc: Arc<Vec<u8>>,
    instance_dir: PathBuf,
) -> Result<Vec<String>, String> {
    // Instalar todos los archivos de cliente: obligatorios y opcionales.
    // Solo se omite lo marcado explícitamente como no soportado en cliente (mods de servidor).
    let client_entries: Vec<&MrpackFile> = index
        .files
        .iter()
        .filter(|entry| mrpack_entry_needed_on_client(entry))
        .collect();

    let total_files = client_entries.len();
    let mut managed_files: Vec<String> = Vec::new();
    for entry in &client_entries {
        let normalized_entry_path = entry.path.replace('\\', "/");
        if let Ok(rel) = safe_relative_path(&normalized_entry_path) {
            if !is_reserved_instance_path(&rel) {
                managed_files.push(rel_path_key(&rel));
            }
        }
    }
    let semaphore = Arc::new(Semaphore::new(10));
    let completed = Arc::new(AtomicUsize::new(0));
    let mut handles = Vec::with_capacity(total_files);

    for entry in client_entries {
        let normalized_entry_path = entry.path.replace('\\', "/");
        let rel_path = safe_relative_path(&normalized_entry_path)?;
        if is_reserved_instance_path(&rel_path) {
            continue;
        }
        // Priorizar cdn.modrinth.com; si el mod no está en Modrinth/CurseForge se
        // acepta cualquier URL HTTPS pública declarada por el .mrpack. En todos
        // los casos el archivo debe coincidir con el hash del índice.
        let download_url = pick_mrpack_download_url(entry)?;

        let expected_hash: (String, &'static str) = if let Some(ref s512) = entry.hashes.sha512 {
            (s512.clone(), "sha512")
        } else if let Some(ref s1) = entry.hashes.sha1 {
            (s1.clone(), "sha1")
        } else {
            return Err(format!(
                "Archivo del modpack sin hash verificable: {}",
                entry.path
            ));
        };

        let dest_path = instance_dir.join(&rel_path);
        let label = entry.path.clone();
        let permit = semaphore
            .clone()
            .acquire_owned()
            .await
            .map_err(|e| format!("Error de concurrencia: {e}"))?;
        let client_clone = client.clone();
        let app_clone = app.clone();
        let completed_clone = completed.clone();
        let inst_id = created.id.clone();

        handles.push(tokio::spawn(async move {
            let bytes = fetch_bytes_public_https(&client_clone, &download_url, MAX_FILE_BYTES)
                .await
                .map_err(|e| format!("No se pudo descargar {}: {e}", label))?;
            verify_bytes_hash(&bytes, &expected_hash.0, expected_hash.1)
                .map_err(|e| format!("{}: {e}", label))?;
            atomic_write_bytes(&dest_path, &bytes)
                .await
                .map_err(|e| format!("Error guardando {}: {e}", label))?;

            let done = completed_clone.fetch_add(1, Ordering::SeqCst) + 1;
            let pct = 5 + ((done as f32 / total_files.max(1) as f32) * 40.0).round() as u8;
            emit_modpack_progress(
                &app_clone,
                &inst_id,
                "installing",
                &format!("Descargando mods del modpack ({done}/{total_files})"),
                pct.min(45),
                &label,
                None,
            );
            drop(permit);
            Ok::<(), String>(())
        }));
    }

    for joined in join_all(handles).await {
        joined.map_err(|e| format!("Fallo en descarga paralela del modpack: {e}"))??;
    }

    // Extraer overrides/ y client-overrides/ directamente en streaming a disco (sin cargar 1 GB en RAM)
    emit_modpack_progress(
        app,
        &created.id,
        "installing",
        "Aplicando configuraciones y overrides del modpack",
        47,
        "overrides/",
        None,
    );

    let mrpack_for_overrides = mrpack_arc.clone();
    let dir_for_overrides = instance_dir.clone();
    let override_files = tokio::task::spawn_blocking(move || {
        extract_mrpack_overrides_to_dir(&mrpack_for_overrides, &dir_for_overrides)
    })
    .await
    .map_err(|e| format!("Error aplicando overrides del .mrpack: {e}"))??;
    managed_files.extend(override_files);
    managed_files.sort();
    managed_files.dedup();
    Ok(managed_files)
}

async fn finish_install(
    app: &AppHandle,
    created: Instance,
    instance_dir: PathBuf,
    install_result: Result<usize, String>,
) -> Result<ModpackInstallResult, String> {
    match install_result {
        Ok(files_installed) => {
            let refreshed = instances::read_instance_file(&instance_dir).await?;
            let _ = app.emit("instances-changed", ());
            Ok(ModpackInstallResult {
                message: format!(
                    "Modpack «{}» instalado ({} archivos + {} {}). Listo para jugar.",
                    refreshed.name,
                    files_installed,
                    refreshed.loader.as_str(),
                    refreshed.version
                ),
                instance: refreshed,
                files_installed,
            })
        }
        Err(err) => {
            emit_modpack_progress(
                app,
                &created.id,
                "error",
                "Error instalando modpack",
                0,
                "",
                Some(err.clone()),
            );
            Err(err)
        }
    }
}

/// Actualiza una instancia Vanilla añadiéndole el cargador compatible (Fabric/Forge/NeoForge/Quilt),
/// instala el perfil del loader y descarga el mod con sus dependencias obligatorias.
#[tauri::command]
pub async fn install_mod_with_loader_upgrade(
    app: AppHandle,
    instance_state: State<'_, InstanceState>,
    content_state: State<'_, ContentState>,
    instance_id: String,
    project_id: String,
    target_loader: ModLoader,
    java_path: Option<String>,
) -> Result<InstallContentResult, String> {
    if target_loader == ModLoader::Vanilla {
        return Err(
            "Selecciona un cargador de mods válido (Fabric, Forge, NeoForge o Quilt).".to_string(),
        );
    }
    let valid_inst_id = instances::validate_instance_id(&instance_id)?;
    let valid_proj_id = validate_modrinth_id(&project_id)?;

    // 1. Actualizar instance.json al nuevo cargador
    let updated = instances::update_instance_loader_internal(
        &app,
        &instance_state,
        &valid_inst_id,
        target_loader,
        None,
    )
    .await?;
    let _ = app.emit("instances-changed", ());

    // 2. Instalar Minecraft + el cargador en Rust
    downloader::install_instance_internal(
        &app,
        &updated.id,
        &updated.version,
        updated.loader.as_str(),
        updated.loader_version.as_deref(),
        java_path.as_deref(),
    )
    .await?;
    let _ = app.emit("instances-changed", ());

    // 3. Instalar el mod y sus dependencias obligatorias en instances/<id>/mods/
    install_content_guarded(
        &app,
        &content_state,
        InstallContentRequest {
            project_id: valid_proj_id,
            instance_id: updated.id,
            version: updated.version,
            loader: updated.loader.as_str().to_string(),
        },
    )
    .await
}

/// Crea automáticamente una nueva instancia compatible con el mod (versión de MC + cargador)
/// e instala tanto Minecraft/loader como el mod y sus dependencias.
#[tauri::command]
pub async fn create_compatible_instance_and_install_mod(
    app: AppHandle,
    instance_state: State<'_, InstanceState>,
    content_state: State<'_, ContentState>,
    project_id: String,
    mc_version: String,
    loader: ModLoader,
    java_path: Option<String>,
) -> Result<ModpackInstallResult, String> {
    if loader == ModLoader::Vanilla {
        return Err("Los mods requieren Fabric, Forge, NeoForge o Quilt.".to_string());
    }
    let valid_proj_id = validate_modrinth_id(&project_id)?;
    validate_mc_version(&mc_version)?;

    let created = instances::create_instance_internal(
        &app,
        &instance_state,
        CreateInstancePayload {
            name: format!("{} {}", loader.as_str(), mc_version),
            icon: Some(pick_icon_for_loader(loader).to_string()),
            custom_icon_path: None,
            version: mc_version.clone(),
            loader,
            loader_version: None,
            memory_mb: None,
            java_path: None,
            jvm_args: None,
            performance_profile: None,
        },
    )
    .await?;
    let _ = app.emit("instances-changed", ());

    downloader::install_instance_internal(
        &app,
        &created.id,
        &created.version,
        created.loader.as_str(),
        None,
        java_path.as_deref(),
    )
    .await?;

    let installed_mod = install_content_guarded(
        &app,
        &content_state,
        InstallContentRequest {
            project_id: valid_proj_id,
            instance_id: created.id.clone(),
            version: created.version.clone(),
            loader: created.loader.as_str().to_string(),
        },
    )
    .await?;

    let dir = instances::instance_dir(&app, &created.id)?;
    let refreshed = instances::read_instance_file(&dir).await?;
    let _ = app.emit("instances-changed", ());

    Ok(ModpackInstallResult {
        message: format!(
            "Instancia «{}» creada e instalada. {}",
            refreshed.name, installed_mod.message
        ),
        instance: refreshed,
        files_installed: installed_mod.files_installed,
    })
}

#[tauri::command]
pub async fn install_modrinth_content(
    app: AppHandle,
    state: State<'_, ContentState>,
    request: InstallContentRequest,
) -> Result<InstallContentResult, String> {
    install_content_guarded(&app, &state, request).await
}

async fn install_content_guarded(
    app: &AppHandle,
    state: &ContentState,
    request: InstallContentRequest,
) -> Result<InstallContentResult, String> {
    let valid_inst_id = instances::validate_instance_id(&request.instance_id)?;
    let valid_proj_id = validate_modrinth_id(&request.project_id)?;
    validate_mc_version(&request.version)?;
    let loader_lower = request.loader.to_ascii_lowercase();
    if !matches!(
        loader_lower.as_str(),
        "vanilla" | "fabric" | "forge" | "neoforge" | "quilt"
    ) {
        return Err("Cargador de instancia inválido.".to_string());
    }

    {
        let mut active = state.active_installs.lock().await;
        if !active.insert(valid_inst_id.clone()) {
            return Err(
                "Ya hay otra instalación de contenido en curso en esta instancia.".to_string(),
            );
        }
    }

    let outcome = install_content_inner(
        app,
        &valid_inst_id,
        &valid_proj_id,
        &request.version,
        &loader_lower,
    )
    .await;

    {
        let mut active = state.active_installs.lock().await;
        active.remove(&valid_inst_id);
    }

    outcome
}

async fn install_content_inner(
    app: &AppHandle,
    instance_id: &str,
    project_id: &str,
    mc_version: &str,
    loader_lower: &str,
) -> Result<InstallContentResult, String> {
    let instance_dir = instances::instance_dir(app, instance_id)?;
    let staging_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("No se pudo resolver app_data_dir: {e}"))?
        .join("downloads")
        .join(Uuid::new_v4().to_string());
    fs::create_dir_all(&staging_dir)
        .await
        .map_err(|e| format!("No se pudo crear carpeta temporal: {e}"))?;

    let client = hardened_http_client(120)?;
    let mut planned: HashMap<PathBuf, PathBuf> = HashMap::new();
    let mut total_bytes: usize = 0;
    let mut committed: Vec<PathBuf> = Vec::new();

    let work: Result<String, String> = async {
        let project: ModrinthProject =
            fetch_modrinth_json(&client, &format!("{MODRINTH_API}/project/{project_id}")).await?;
        if !matches!(
            project.project_type.as_str(),
            "mod" | "resourcepack" | "shader" | "datapack"
        ) {
            return Err(
                "Usa install_modrinth_modpack para instalar modpacks automáticamente.".to_string(),
            );
        }

        let filter_loader = project.project_type == "mod";
        let root_version =
            fetch_compatible_version(&client, project_id, mc_version, loader_lower, filter_loader)
                .await?;

        match project.project_type.as_str() {
            "mod" => {
                let mut resolved: HashMap<String, String> = HashMap::new();
                let mut stack: Vec<ModrinthVersion> = vec![root_version];

                while let Some(ver) = stack.pop() {
                    validate_modrinth_id(&ver.id)?;
                    validate_modrinth_id(&ver.project_id)?;
                    if let Some(prev) = resolved.get(&ver.project_id) {
                        if prev != &ver.id {
                            return Err(
                                "Conflicto de dependencias con versiones incompatibles.".to_string()
                            );
                        }
                        continue;
                    }
                    if resolved.len() >= 150 {
                        return Err("Demasiadas dependencias recursivas.".to_string());
                    }
                    if !ver.game_versions.iter().any(|v| v == mc_version)
                        || !ver
                            .loaders
                            .iter()
                            .any(|l| l.eq_ignore_ascii_case(loader_lower))
                    {
                        return Err(
                            "Una dependencia obligatoria no es compatible con esta instancia."
                                .to_string(),
                        );
                    }
                    resolved.insert(ver.project_id.clone(), ver.id.clone());

                    for dep in &ver.dependencies {
                        if dep.dependency_type != "required" {
                            continue;
                        }
                        let req_ver = if let Some(ref dep_ver_id) = dep.version_id {
                            let clean_vid = validate_modrinth_id(dep_ver_id)?;
                            fetch_modrinth_json::<ModrinthVersion>(
                                &client,
                                &format!("{MODRINTH_API}/version/{clean_vid}"),
                            )
                            .await?
                        } else if let Some(ref dep_proj_id) = dep.project_id {
                            let clean_pid = validate_modrinth_id(dep_proj_id)?;
                            fetch_compatible_version(
                                &client,
                                &clean_pid,
                                mc_version,
                                loader_lower,
                                true,
                            )
                            .await?
                        } else {
                            return Err("Dependencia obligatoria sin identificador.".to_string());
                        };
                        stack.push(req_ver);
                    }

                    let (filename, bytes) =
                        download_modrinth_artifact(&client, &ver, ".jar").await?;
                    stage_file(
                        &staging_dir,
                        &mut planned,
                        &mut total_bytes,
                        &format!("mods/{filename}"),
                        &bytes,
                    )
                    .await?;
                }
            }
            "shader" | "resourcepack" | "datapack" => {
                let (filename, bytes) =
                    download_modrinth_artifact(&client, &root_version, ".zip").await?;
                let folder = match project.project_type.as_str() {
                    "shader" => "shaderpacks",
                    "datapack" => "datapacks",
                    _ => "resourcepacks",
                };
                stage_file(
                    &staging_dir,
                    &mut planned,
                    &mut total_bytes,
                    &format!("{folder}/{filename}"),
                    &bytes,
                )
                .await?;
            }
            _ => unreachable!(),
        }

        let mut to_commit: Vec<(PathBuf, PathBuf)> = Vec::new();
        for (rel, staged) in &planned {
            let target = instance_dir.join(rel);
            if let Ok(meta) = fs::metadata(&target).await {
                if !meta.is_file() {
                    return Err(format!("Conflicto de destino en {}", rel.display()));
                }
                let existing_bytes = fs::read(&target)
                    .await
                    .map_err(|e| format!("Error leyendo archivo existente: {e}"))?;
                let staged_bytes = fs::read(staged)
                    .await
                    .map_err(|e| format!("Error leyendo archivo preparado: {e}"))?;
                if existing_bytes != staged_bytes {
                    return Err(format!(
                        "Ya existe un archivo distinto en {}. Usa una instancia nueva o limpia ese archivo.",
                        rel.display()
                    ));
                }
                continue;
            }
            to_commit.push((staged.clone(), target));
        }

        for (staged, target) in to_commit {
            if let Some(parent) = target.parent() {
                fs::create_dir_all(parent)
                    .await
                    .map_err(|e| format!("Error creando carpeta destino: {e}"))?;
            }
            fs::rename(&staged, &target)
                .await
                .map_err(|e| format!("Error moviendo archivo instalado: {e}"))?;
            committed.push(target);
        }

        Ok(project.project_type)
    }
    .await;

    let _ = fs::remove_dir_all(&staging_dir).await;

    match work {
        Ok(_) => {
            let count = committed.len();
            Ok(InstallContentResult {
                message: format!("Contenido instalado y verificado ({count} archivos nuevos)."),
                files_installed: count,
            })
        }
        Err(err) => {
            for path in committed {
                let _ = fs::remove_file(path).await;
            }
            Err(err)
        }
    }
}

async fn fetch_compatible_version(
    client: &reqwest::Client,
    project_id: &str,
    mc_version: &str,
    loader_lower: &str,
    filter_loader: bool,
) -> Result<ModrinthVersion, String> {
    let mut url = url::Url::parse(&format!("{MODRINTH_API}/project/{project_id}/version"))
        .map_err(|e| e.to_string())?;
    {
        let mut pairs = url.query_pairs_mut();
        let game_versions = serde_json::to_string(&[mc_version]).map_err(|e| e.to_string())?;
        pairs.append_pair("game_versions", &game_versions);
        if filter_loader {
            if loader_lower == "vanilla" {
                return Err("Esta instancia es Vanilla y necesita Fabric, Forge, NeoForge o Quilt para ejecutar mods.".to_string());
            }
            let loaders = serde_json::to_string(&[loader_lower]).map_err(|e| e.to_string())?;
            pairs.append_pair("loaders", &loaders);
        }
    }
    let versions: Vec<ModrinthVersion> = fetch_modrinth_json(client, url.as_str()).await?;
    let chosen = versions.into_iter().next().ok_or_else(|| {
        format!("No existe una versión compatible para Minecraft {mc_version} ({loader_lower}).")
    })?;
    if chosen.project_id != project_id {
        return Err("Respuesta de proyecto Modrinth inconsistente.".to_string());
    }
    Ok(chosen)
}

async fn download_modrinth_artifact(
    client: &reqwest::Client,
    version: &ModrinthVersion,
    expected_ext: &str,
) -> Result<(String, Vec<u8>), String> {
    let file = version
        .files
        .iter()
        .find(|f| f.primary)
        .or_else(|| version.files.first())
        .ok_or("La versión de Modrinth no contiene archivos.")?;

    validate_filename(&file.filename, expected_ext)?;
    validate_https_url(&file.url, &["cdn.modrinth.com"])?;
    let bytes =
        fetch_bytes_limited(client, &file.url, &["cdn.modrinth.com"], MAX_FILE_BYTES).await?;
    if let Some(ref sha512) = file.hashes.sha512 {
        verify_bytes_hash(&bytes, sha512, "sha512")?;
    } else if let Some(ref sha1) = file.hashes.sha1 {
        verify_bytes_hash(&bytes, sha1, "sha1")?;
    } else {
        return Err("Archivo de Modrinth sin hash verificable.".to_string());
    }
    Ok((file.filename.clone(), bytes))
}

async fn stage_file(
    staging_dir: &Path,
    planned: &mut HashMap<PathBuf, PathBuf>,
    total_bytes: &mut usize,
    rel_path: &str,
    bytes: &[u8],
) -> Result<(), String> {
    let clean_rel = safe_relative_path(rel_path)?;
    *total_bytes = total_bytes
        .checked_add(bytes.len())
        .ok_or("Desbordamiento de tamaño de instalación.")?;
    if *total_bytes > MAX_TOTAL_INSTALL_BYTES || planned.len() >= MAX_FILES_PER_INSTALL {
        return Err(
            "El paquete supera el límite de instalación (2 GB / 10000 archivos).".to_string(),
        );
    }
    let staged_file = staging_dir.join(format!("{}-{}.bin", planned.len(), Uuid::new_v4()));
    fs::write(&staged_file, bytes)
        .await
        .map_err(|e| format!("Error guardando archivo en staging: {e}"))?;
    planned.insert(clean_rel, staged_file);
    Ok(())
}

fn read_mrpack_index(bytes: &[u8]) -> Result<MrpackIndex, String> {
    let cursor = std::io::Cursor::new(bytes);
    let mut archive =
        zip::ZipArchive::new(cursor).map_err(|e| format!("Archivo .mrpack inválido: {e}"))?;
    if archive.len() > 25_000 {
        return Err("El .mrpack excede el límite máximo de entradas.".to_string());
    }
    let mut entry = archive
        .by_name("modrinth.index.json")
        .map_err(|_| "El paquete .mrpack no contiene modrinth.index.json.".to_string())?;
    let mut buf = Vec::new();
    let mut limited = (&mut entry).take((MAX_JSON_BYTES as u64) + 1);
    limited
        .read_to_end(&mut buf)
        .map_err(|e| format!("Error leyendo modrinth.index.json: {e}"))?;
    if buf.len() > MAX_JSON_BYTES {
        return Err("modrinth.index.json supera el límite permitido.".to_string());
    }
    serde_json::from_slice::<MrpackIndex>(&buf)
        .map_err(|e| format!("modrinth.index.json inválido: {e}"))
}

fn is_junk_mod_folder_entry(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.starts_with('.')
        || lower == "thumbs.db"
        || lower == "desktop.ini"
        || lower.starts_with("__macosx")
}

#[derive(Debug, Default)]
struct ModIdentity {
    id: Option<String>,
    version: Option<String>,
}

fn normalize_mod_id(raw: &str) -> Option<String> {
    let clean: String = raw
        .trim()
        .to_ascii_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.'))
        .collect();
    (!clean.is_empty()).then_some(clean)
}

fn sanitize_mod_component(raw: &str, max_len: usize) -> String {
    let clean: String = raw
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '+' | '-') {
                c
            } else {
                '-'
            }
        })
        .collect();
    let trimmed = clean.trim_matches(|c| matches!(c, '.' | '-' | ' '));
    trimmed.chars().take(max_len).collect()
}

fn parse_json_mod_identity(bytes: &[u8], quilt: bool) -> ModIdentity {
    let Ok(value) = serde_json::from_slice::<serde_json::Value>(bytes) else {
        return ModIdentity::default();
    };
    let source = if quilt {
        value.get("quilt_loader").unwrap_or(&value)
    } else {
        &value
    };
    let id = source
        .get("id")
        .and_then(|v| v.as_str())
        .and_then(normalize_mod_id);
    let version = source
        .get("version")
        .and_then(|v| v.as_str())
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty() && !v.contains("${"));
    ModIdentity { id, version }
}

fn parse_mod_identity(kind: &str, bytes: &[u8]) -> ModIdentity {
    match kind {
        "fabric" => parse_json_mod_identity(bytes, false),
        "quilt" => parse_json_mod_identity(bytes, true),
        "mcmod" => {
            let Ok(value) = serde_json::from_slice::<serde_json::Value>(bytes) else {
                return ModIdentity::default();
            };
            let list = value
                .get("modList")
                .and_then(|v| v.as_array())
                .or_else(|| value.as_array());
            let first = list.and_then(|items| items.first());
            let id = first
                .and_then(|m| m.get("modid").or_else(|| m.get("modId")))
                .and_then(|v| v.as_str())
                .and_then(normalize_mod_id);
            let version = first
                .and_then(|m| m.get("version"))
                .and_then(|v| v.as_str())
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty() && !v.contains("${"));
            ModIdentity { id, version }
        }
        "toml" => {
            let text = String::from_utf8_lossy(bytes);
            let Ok(value) = toml::from_str::<toml::Value>(&text) else {
                return ModIdentity::default();
            };
            let first = value
                .get("mods")
                .and_then(|v| v.as_array())
                .and_then(|items| items.first());
            let id = first
                .and_then(|m| m.get("modId"))
                .and_then(|v| v.as_str())
                .and_then(normalize_mod_id);
            let version = first
                .and_then(|m| m.get("version"))
                .and_then(|v| v.as_str())
                .map(|v| v.trim().to_string())
                .filter(|v| !v.is_empty() && !v.contains("${"));
            ModIdentity { id, version }
        }
        _ => ModIdentity::default(),
    }
}

const MOD_METADATA_FILES: &[(&str, &str)] = &[
    ("fabric.mod.json", "fabric"),
    ("quilt.mod.json", "quilt"),
    ("mcmod.info", "mcmod"),
    ("META-INF/neoforge.mods.toml", "toml"),
    ("META-INF/mods.toml", "toml"),
];

fn read_mod_identity_from_dir(root: &Path) -> (ModIdentity, bool) {
    for &(rel, kind) in MOD_METADATA_FILES {
        let path = root.join(rel);
        let Ok(meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if !meta.is_file() || meta.len() > 512 * 1024 {
            continue;
        }
        let Ok(bytes) = std::fs::read(&path) else {
            continue;
        };
        return (parse_mod_identity(kind, &bytes), true);
    }
    (ModIdentity::default(), false)
}

fn read_mod_identity_from_jar(path: &Path) -> Option<String> {
    let file = std::fs::File::open(path).ok()?;
    let mut archive = zip::ZipArchive::new(file).ok()?;
    for &(rel, kind) in MOD_METADATA_FILES {
        let Ok(entry) = archive.by_name(rel) else {
            continue;
        };
        if entry.size() > 512 * 1024 {
            continue;
        }
        let mut bytes = Vec::new();
        if entry.take(512 * 1024 + 1).read_to_end(&mut bytes).is_err()
            || bytes.len() > 512 * 1024
        {
            continue;
        }
        let identity = parse_mod_identity(kind, &bytes);
        if identity.id.is_some() {
            return identity.id;
        }
    }
    None
}

fn find_exploded_mod_root(dir: &Path, depth: usize) -> Option<(PathBuf, ModIdentity)> {
    let (identity, has_marker) = read_mod_identity_from_dir(dir);
    if has_marker {
        return Some((dir.to_path_buf(), identity));
    }
    if depth == 0 {
        return None;
    }
    let mut subdirs = Vec::new();
    for entry in std::fs::read_dir(dir).ok()? {
        let entry = entry.ok()?;
        let file_type = entry.file_type().ok()?;
        if file_type.is_dir() && !file_type.is_symlink() {
            subdirs.push(entry.path());
        }
    }
    if subdirs.len() == 1 {
        find_exploded_mod_root(&subdirs[0], depth - 1)
    } else {
        None
    }
}

fn collect_mod_files_for_jar(
    root: &Path,
    path: &Path,
    out: &mut Vec<(String, PathBuf)>,
) -> Result<(), String> {
    let meta = std::fs::symlink_metadata(path)
        .map_err(|e| format!("Error leyendo archivo de mod descomprimido: {e}"))?;
    if meta.file_type().is_symlink() {
        return Ok(());
    }
    if meta.is_dir() {
        for entry in std::fs::read_dir(path)
            .map_err(|e| format!("Error leyendo carpeta de mod descomprimido: {e}"))?
        {
            let entry = entry
                .map_err(|e| format!("Error leyendo carpeta de mod descomprimido: {e}"))?;
            let name = entry.file_name().to_string_lossy().to_string();
            if is_junk_mod_folder_entry(&name) {
                continue;
            }
            collect_mod_files_for_jar(root, &entry.path(), out)?;
        }
        return Ok(());
    }
    if !meta.is_file() {
        return Ok(());
    }
    let rel = path
        .strip_prefix(root)
        .map_err(|_| "Archivo de mod fuera de su carpeta".to_string())?;
    let key = rel.to_string_lossy().replace('\\', "/");
    if key.is_empty() || key.len() > 360 {
        return Ok(());
    }
    safe_relative_path(&key)?;
    out.push((key, path.to_path_buf()));
    Ok(())
}

fn create_recovered_mod_jar(
    jar_path: &Path,
    root: &Path,
    remove_entries: &[PathBuf],
) -> Result<(), String> {
    use std::io::Write;
    let mut files: Vec<(String, PathBuf)> = Vec::new();
    for entry in remove_entries {
        if entry == root || entry.starts_with(root) {
            collect_mod_files_for_jar(root, entry, &mut files)?;
        } else if root.starts_with(entry) {
            collect_mod_files_for_jar(root, root, &mut files)?;
        }
    }
    if files.len() > MAX_FILES_PER_INSTALL {
        return Err("El mod descomprimido supera el límite de archivos permitido.".to_string());
    }
    files.sort_by(|a, b| a.0.cmp(&b.0));
    files.dedup_by(|a, b| a.0 == b.0);

    let parent = jar_path.parent().ok_or("Ruta de mod inválida")?;
    let tmp = parent.join(format!(".recovered-{}.tmp", Uuid::new_v4()));
    let write_result = (|| -> Result<(), String> {
        let file = std::fs::File::create(&tmp)
            .map_err(|e| format!("No se pudo crear el JAR del mod: {e}"))?;
        let mut zip = zip::ZipWriter::new(file);
        let opts = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        for (name, src) in &files {
            zip.start_file(name.as_str(), opts)
                .map_err(|e| format!("No se pudo empaquetar {name}: {e}"))?;
            let mut input = std::fs::File::open(src)
                .map_err(|e| format!("No se pudo leer {name}: {e}"))?;
            std::io::copy(&mut input, &mut zip)
                .map_err(|e| format!("No se pudo escribir {name}: {e}"))?;
        }
        let mut out = zip
            .finish()
            .map_err(|e| format!("No se pudo cerrar el JAR: {e}"))?;
        out.flush()
            .map_err(|e| format!("No se pudo guardar el JAR: {e}"))?;
        out.sync_all()
            .map_err(|e| format!("No se pudo guardar el JAR: {e}"))?;
        drop(out);
        std::fs::rename(&tmp, jar_path)
            .map_err(|e| format!("No se pudo colocar el JAR del mod: {e}"))?;
        Ok(())
    })();
    if write_result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    write_result
}

fn recovered_mod_jar_name(
    identity: &ModIdentity,
    existing_names_lower: &HashSet<String>,
) -> String {
    let base = identity
        .id
        .as_deref()
        .map(|s| sanitize_mod_component(s, 60))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "mod-recuperado".to_string());
    let version = identity
        .version
        .as_deref()
        .map(|s| sanitize_mod_component(s, 40))
        .filter(|s| !s.is_empty());
    let base_name = match version {
        Some(v) => format!("{base}-{v}.jar"),
        None => format!("{base}.jar"),
    };
    if !existing_names_lower.contains(&base_name.to_ascii_lowercase()) {
        return base_name;
    }
    let stem = base_name.trim_end_matches(".jar").to_string();
    let mut index = 2u32;
    loop {
        let suffix = if index == 2 {
            "-recuperado".to_string()
        } else {
            format!("-recuperado-{index}")
        };
        let candidate = format!("{stem}{suffix}.jar");
        if !existing_names_lower.contains(&candidate.to_ascii_lowercase()) {
            return candidate;
        }
        index += 1;
    }
}

fn remove_exploded_entry(path: &Path) -> Result<(), String> {
    let meta = std::fs::symlink_metadata(path)
        .map_err(|e| format!("No se pudo leer el archivo del mod descomprimido: {e}"))?;
    if meta.file_type().is_symlink() {
        return Ok(());
    }
    if meta.is_dir() {
        std::fs::remove_dir_all(path)
            .map_err(|e| format!("No se pudo limpiar la carpeta del mod descomprimido: {e}"))
    } else {
        std::fs::remove_file(path)
            .map_err(|e| format!("No se pudo limpiar el archivo del mod descomprimido: {e}"))
    }
}

struct ExplodedModDir {
    root: PathBuf,
    remove_entries: Vec<PathBuf>,
    identity: ModIdentity,
}

fn recover_exploded_mods(instance_dir: &Path, written: &mut Vec<String>) -> Result<(), String> {
    let mods_dir = instance_dir.join("mods");
    if !mods_dir.is_dir() {
        return Ok(());
    }

    let mut existing_ids: HashSet<String> = HashSet::new();
    let mut top_files: Vec<(String, PathBuf)> = Vec::new();
    let mut top_dirs: Vec<(String, PathBuf)> = Vec::new();
    let mut existing_names_lower: HashSet<String> = HashSet::new();
    for entry in std::fs::read_dir(&mods_dir)
        .map_err(|e| format!("No se pudo leer la carpeta mods: {e}"))?
    {
        let entry = entry.map_err(|e| format!("No se pudo leer la carpeta mods: {e}"))?;
        let file_type = entry
            .file_type()
            .map_err(|e| format!("No se pudo leer la carpeta mods: {e}"))?;
        if file_type.is_symlink() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        let path = entry.path();
        if file_type.is_dir() {
            top_dirs.push((name, path));
        } else if file_type.is_file() {
            if name.to_ascii_lowercase().ends_with(".jar") {
                if let Some(id) = read_mod_identity_from_jar(&path) {
                    existing_ids.insert(id);
                }
            }
            top_files.push((name, path));
        }
    }
    for (name, _) in top_files.iter().chain(top_dirs.iter()) {
        existing_names_lower.insert(name.to_ascii_lowercase());
    }

    let is_mod_archive = |name: &str| {
        let lower = name.to_ascii_lowercase();
        lower.ends_with(".jar")
            || lower.ends_with(".zip")
            || lower.ends_with(".jar.disabled")
            || lower.ends_with(".zip.disabled")
    };

    let mut exploded: Vec<ExplodedModDir> = Vec::new();
    let (root_identity, root_has_marker) = read_mod_identity_from_dir(&mods_dir);
    if root_has_marker {
        let mut remove_entries = Vec::new();
        for (name, path) in &top_files {
            if is_mod_archive(name) || is_junk_mod_folder_entry(name) {
                continue;
            }
            remove_entries.push(path.clone());
        }
        for (name, path) in &top_dirs {
            if is_junk_mod_folder_entry(name) {
                continue;
            }
            remove_entries.push(path.clone());
        }
        if !remove_entries.is_empty() {
            exploded.push(ExplodedModDir {
                root: mods_dir.clone(),
                remove_entries,
                identity: root_identity,
            });
        }
    } else {
        for (name, path) in &top_dirs {
            if is_junk_mod_folder_entry(name) {
                continue;
            }
            if let Some((mod_root, identity)) = find_exploded_mod_root(path, 2) {
                exploded.push(ExplodedModDir {
                    root: mod_root,
                    remove_entries: vec![path.clone()],
                    identity,
                });
            }
        }
    }

    if exploded.is_empty() {
        return Ok(());
    }

    let mut created_jars: Vec<String> = Vec::new();
    for item in exploded {
        if let Some(ref id) = item.identity.id {
            if existing_ids.contains(id) {
                // Ya hay un JAR con ese mod (por ejemplo, descargado desde Modrinth):
                // la copia descomprimida es redundante y solo ensucia mods/.
                for path in &item.remove_entries {
                    remove_exploded_entry(path)?;
                }
                continue;
            }
        }
        let jar_name = recovered_mod_jar_name(&item.identity, &existing_names_lower);
        let jar_path = mods_dir.join(&jar_name);
        create_recovered_mod_jar(&jar_path, &item.root, &item.remove_entries)?;
        for path in &item.remove_entries {
            remove_exploded_entry(path)?;
        }
        existing_names_lower.insert(jar_name.to_ascii_lowercase());
        if let Some(id) = item.identity.id {
            existing_ids.insert(id);
        }
        created_jars.push(format!("mods/{jar_name}"));
    }

    // Quitar del seguimiento los archivos sueltos ya eliminados y registrar los JAR recuperados.
    written.retain(|key| instance_dir.join(key).is_file());
    written.extend(created_jars);
    Ok(())
}

fn extract_mrpack_overrides_to_dir(
    bytes: &[u8],
    instance_dir: &Path,
) -> Result<Vec<String>, String> {
    use std::io::Write;
    let cursor = std::io::Cursor::new(bytes);
    let mut archive =
        zip::ZipArchive::new(cursor).map_err(|e| format!("Archivo .mrpack inválido: {e}"))?;
    if archive.len() > 25_000 {
        return Err("El .mrpack excede el límite máximo de entradas.".to_string());
    }

    let mut total_uncompressed: u64 = 0;
    let mut written: Vec<String> = Vec::new();
    let mut buf = [0u8; 32768];

    // Primero overrides/ y después client-overrides/ para que el cliente tenga prioridad.
    for layer in ["overrides/", "client-overrides/"] {
        for i in 0..archive.len() {
            let mut entry = archive
                .by_index(i)
                .map_err(|e| format!("Error leyendo entrada del .mrpack: {e}"))?;
            if entry.is_dir() {
                continue;
            }
            let name = entry.name().replace('\\', "/");
            let lower_name = name.to_ascii_lowercase();
            if name.is_empty()
                || name.starts_with("__MACOSX/")
                || lower_name.contains("/__macosx/")
                || lower_name.ends_with("/.ds_store")
                || lower_name == ".ds_store"
                || lower_name.ends_with("/thumbs.db")
                || lower_name.ends_with("/desktop.ini")
            {
                continue;
            }

            let Some(stripped) = name.strip_prefix(layer) else {
                continue;
            };
            if stripped.is_empty() {
                continue;
            }

            let rel = safe_relative_path(stripped)?;
            if is_reserved_instance_path(&rel) {
                continue;
            }
            let target = instance_dir.join(&rel);
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent)
                    .map_err(|e| format!("Error creando carpeta override: {e}"))?;
            }

            let mut out = std::fs::File::create(&target)
                .map_err(|e| format!("Error creando override {stripped}: {e}"))?;
            let mut entry_bytes: u64 = 0;
            loop {
                let n = entry
                    .read(&mut buf)
                    .map_err(|e| format!("Error descomprimiendo override {stripped}: {e}"))?;
                if n == 0 {
                    break;
                }
                entry_bytes += n as u64;
                total_uncompressed += n as u64;
                if entry_bytes > MAX_FILE_BYTES as u64 || total_uncompressed > MAX_OVERRIDES_BYTES {
                    drop(out);
                    let _ = std::fs::remove_file(&target);
                    return Err("El .mrpack supera el límite de extracción segura (1 GB).".to_string());
                }
                out.write_all(&buf[..n])
                    .map_err(|e| format!("Error escribiendo override {stripped}: {e}"))?;
            }
            written.push(rel_path_key(&rel));
        }
    }

    recover_exploded_mods(instance_dir, &mut written)?;
    written.retain(|key| instance_dir.join(key).is_file());
    written.sort();
    written.dedup();
    Ok(written)
}

#[cfg(test)]
mod mrpack_tests {
    use super::*;
    use std::io::Write;

    fn build_zip(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut writer = zip::ZipWriter::new(std::io::Cursor::new(Vec::new()));
        let opts = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated);
        for (name, bytes) in entries {
            writer.start_file(*name, opts).unwrap();
            writer.write_all(bytes).unwrap();
        }
        writer.finish().unwrap().into_inner()
    }

    fn mrpack_file(value: serde_json::Value) -> MrpackFile {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn client_filter_includes_optional_and_url_picker_accepts_external_hosts() {
        let required = mrpack_file(serde_json::json!({
            "path": "mods/a.jar",
            "hashes": {"sha1": "a".repeat(40)},
            "downloads": ["https://cdn.modrinth.com/data/a/a.jar"],
            "env": {"client": "required", "server": "unsupported"}
        }));
        let optional = mrpack_file(serde_json::json!({
            "path": "mods/b.jar",
            "hashes": {"sha1": "b".repeat(40)},
            "downloads": ["https://downloads.example.org/b.jar"],
            "env": {"client": "optional", "server": "required"}
        }));
        let unsupported = mrpack_file(serde_json::json!({
            "path": "mods/server.jar",
            "hashes": {"sha1": "c".repeat(40)},
            "downloads": ["https://cdn.modrinth.com/data/c/server.jar"],
            "env": {"client": "unsupported", "server": "required"}
        }));
        let no_env = mrpack_file(serde_json::json!({
            "path": "mods/d.jar",
            "hashes": {"sha1": "d".repeat(40)},
            "downloads": ["https://github.com/owner/repo/releases/download/v1/d.jar"]
        }));

        assert!(mrpack_entry_needed_on_client(&required));
        assert!(mrpack_entry_needed_on_client(&optional));
        assert!(!mrpack_entry_needed_on_client(&unsupported));
        assert!(mrpack_entry_needed_on_client(&no_env));

        assert_eq!(
            pick_mrpack_download_url(&optional).unwrap(),
            "https://downloads.example.org/b.jar"
        );
        assert_eq!(
            pick_mrpack_download_url(&no_env).unwrap(),
            "https://github.com/owner/repo/releases/download/v1/d.jar"
        );

        // Prefiere cdn.modrinth.com cuando hay varios espejos
        let multi = mrpack_file(serde_json::json!({
            "path": "mods/e.jar",
            "hashes": {"sha1": "e".repeat(40)},
            "downloads": [
                "https://downloads.example.org/e.jar",
                "https://cdn.modrinth.com/data/e/e.jar"
            ]
        }));
        assert_eq!(
            pick_mrpack_download_url(&multi).unwrap(),
            "https://cdn.modrinth.com/data/e/e.jar"
        );

        let unsafe_only = mrpack_file(serde_json::json!({
            "path": "mods/f.jar",
            "hashes": {"sha1": "f".repeat(40)},
            "downloads": ["http://example.org/f.jar", "https://127.0.0.1/f.jar"]
        }));
        assert!(pick_mrpack_download_url(&unsafe_only).is_err());
    }

    #[test]
    fn overrides_repack_subdirectory_mod_into_jar_and_client_wins() {
        let base = std::env::temp_dir().join(format!("visco-mrpack-{}", Uuid::new_v4()));
        let fabric = br#"{"schemaVersion":1,"id":"custommod","version":"1.2.3","name":"Custom Mod"}"#;
        let mrpack = build_zip(&[
            ("overrides/config/example.txt", b"base"),
            ("client-overrides/config/example.txt", b"client"),
            ("overrides/mods/CustomMod/fabric.mod.json", fabric),
            ("overrides/mods/CustomMod/com/example/Main.class", b"class-bytes"),
            ("overrides/mods/CustomMod/assets/custommod/lang/en_us.json", b"{}"),
        ]);

        let written = extract_mrpack_overrides_to_dir(&mrpack, &base).unwrap();
        assert_eq!(
            std::fs::read_to_string(base.join("config/example.txt")).unwrap(),
            "client"
        );
        assert_eq!(written, vec!["config/example.txt", "mods/custommod-1.2.3.jar"]);
        assert!(!base.join("mods/CustomMod").exists());

        let jar_path = base.join("mods/custommod-1.2.3.jar");
        let mut jar = zip::ZipArchive::new(std::fs::File::open(&jar_path).unwrap()).unwrap();
        let names: Vec<String> = jar.file_names().map(|s| s.to_string()).collect();
        assert!(names.contains(&"fabric.mod.json".to_string()));
        assert!(names.contains(&"com/example/Main.class".to_string()));
        assert!(names.contains(&"assets/custommod/lang/en_us.json".to_string()));
        let mut text = String::new();
        jar.by_name("com/example/Main.class").unwrap().read_to_string(&mut text).unwrap();
        assert_eq!(text, "class-bytes");

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn overrides_repack_root_exploded_mod_and_skip_duplicate_of_existing_jar() {
        let base = std::env::temp_dir().join(format!("visco-mrpack-{}", Uuid::new_v4()));
        let root_loose = br#"{"schemaVersion":1,"id":"loosemod","version":"0.4.0"}"#;
        let mrpack = build_zip(&[
            ("overrides/mods/fabric.mod.json", root_loose),
            ("overrides/mods/loosemod.mixins.json", b"{}"),
            ("overrides/mods/com/example/Loose.class", b"included"),
            ("overrides/mods/assets/loosemod/icon.png", b"png"),
        ]);
        let written = extract_mrpack_overrides_to_dir(&mrpack, &base).unwrap();
        assert_eq!(written, vec!["mods/loosemod-0.4.0.jar"]);
        assert!(!base.join("mods/fabric.mod.json").exists());
        assert!(!base.join("mods/com").exists());
        assert!(base.join("mods/loosemod-0.4.0.jar").is_file());
        let _ = std::fs::remove_dir_all(&base);

        // Si el mod ya existe como JAR (descargado en files[]), la copia suelta solo se limpia.
        let base = std::env::temp_dir().join(format!("visco-mrpack-{}", Uuid::new_v4()));
        let existing_jar = build_zip(&[(
            "fabric.mod.json",
            br#"{"schemaVersion":1,"id":"battlecam","version":"0.1.0-alpha"}"#,
        )]);
        let loose = br#"{"schemaVersion":1,"id":"battlecam","version":"0.1.0-alpha"}"#;
        let mrpack = build_zip(&[
            ("overrides/mods/BattleCam-2.0.0-1.8.jar", existing_jar.as_slice()),
            ("overrides/mods/fabric.mod.json", loose),
            ("overrides/mods/battlecam.mixins.json", b"{}"),
            ("overrides/mods/com/example/BattleCam.class", b"old"),
            ("overrides/mods/META-INF/MANIFEST.MF", b"Manifest-Version: 1.0\n"),
        ]);
        let written = extract_mrpack_overrides_to_dir(&mrpack, &base).unwrap();
        assert_eq!(written, vec!["mods/BattleCam-2.0.0-1.8.jar"]);
        assert!(base.join("mods/BattleCam-2.0.0-1.8.jar").is_file());
        assert!(!base.join("mods/fabric.mod.json").exists());
        assert!(!base.join("mods/com").exists());
        assert!(!base.join("mods/META-INF").exists());
        assert!(!base.join("mods/battlecam-0.1.0-alpha.jar").exists());
        let _ = std::fs::remove_dir_all(&base);
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ModpackMetaDisk {
    project_id: Option<String>,
}

fn clean_modpack_search_name(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut in_brackets = false;
    for ch in raw.chars() {
        if matches!(ch, '[' | '(') {
            in_brackets = true;
            continue;
        }
        if matches!(ch, ']' | ')') {
            in_brackets = false;
            continue;
        }
        if in_brackets || matches!(ch, '™' | '®' | '©') {
            continue;
        }
        out.push(ch);
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn normalize_match_tokens(raw: &str) -> Vec<String> {
    let cleaned = clean_modpack_search_name(raw).to_ascii_lowercase();
    cleaned
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|tok| {
            !tok.is_empty()
                && !matches!(
                    *tok,
                    "fabric" | "forge" | "neoforge" | "quilt" | "modpack" | "official" | "edition"
                )
        })
        .map(|s| s.to_string())
        .collect()
}

pub fn title_match_score(instance_name: &str, candidate_title: &str) -> f32 {
    let a = normalize_match_tokens(instance_name);
    let b = normalize_match_tokens(candidate_title);
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    if a == b {
        return 1.0;
    }
    let matched = a.iter().filter(|tok| b.contains(tok)).count();
    matched as f32 / a.len() as f32
}

fn is_generic_instance_name(clean_name: &str) -> bool {
    let lower = clean_name.to_ascii_lowercase();
    let tokens: Vec<&str> = lower
        .split(|c: char| !c.is_ascii_alphanumeric() && c != '.')
        .filter(|t| !t.is_empty())
        .collect();
    if tokens.is_empty() {
        return true;
    }
    tokens.iter().all(|tok| {
        matches!(
            *tok,
            "vanilla"
                | "fabric"
                | "forge"
                | "neoforge"
                | "quilt"
                | "minecraft"
                | "mc"
                | "mi"
                | "my"
                | "instancia"
                | "instance"
                | "mundo"
                | "world"
                | "survival"
                | "test"
        ) || tok.chars().all(|c| c.is_ascii_digit() || c == '.')
    })
}

async fn resolve_single_instance_cover(
    app: &AppHandle,
    client: &reqwest::Client,
    inst: &Instance,
) -> Vec<String> {
    // 1. Si la instancia proviene de Modrinth (orbit-modpack.json / orbyn-modpack.json), consultar proyecto exacto
    if let Ok(dir) = instances::instance_dir(app, &inst.id) {
        for meta_name in ["orbit-modpack.json", "orbyn-modpack.json"] {
            let meta_path = dir.join(meta_name);
            if let Ok(raw) = fs::read_to_string(&meta_path).await {
                if let Ok(parsed) = serde_json::from_str::<ModpackMetaDisk>(&raw) {
                    if let Some(pid) = parsed
                        .project_id
                        .as_deref()
                        .and_then(|id| validate_modrinth_id(id).ok())
                    {
                        if let Ok(project) = fetch_modrinth_json::<ModrinthProject>(
                            client,
                            &format!("{MODRINTH_API}/project/{pid}"),
                        )
                        .await
                        {
                            return modrinth_gallery_urls(&project.gallery);
                        }
                    }
                }
            }
        }
    }

    let clean_name = clean_modpack_search_name(&inst.name);
    if clean_name.len() < 3 || is_generic_instance_name(&clean_name) {
        return Vec::new();
    }

    // 2. Buscar coincidencia en Modrinth (galería 16:9 primero, logo HD como respaldo)
    if let Ok(mut url) = url::Url::parse(&format!("{MODRINTH_API}/search")) {
        url.query_pairs_mut()
            .append_pair("query", &clean_name)
            .append_pair("facets", r#"[["project_type:modpack"]]"#)
            .append_pair("limit", "6")
            .append_pair("index", "relevance");
        if let Ok(res) = fetch_modrinth_json::<ModrinthSearchResult>(client, url.as_str()).await {
            let mut best_score = 0.0_f32;
            let mut best_project = None;
            for hit in res.hits {
                let score = title_match_score(&clean_name, &hit.title);
                if score >= 0.8 && score > best_score {
                    best_score = score;
                    best_project = Some(hit.project_id);
                }
            }
            if let Some(pid) = best_project.and_then(|id| validate_modrinth_id(&id).ok()) {
                if let Ok(project) = fetch_modrinth_json::<ModrinthProject>(
                    client,
                    &format!("{MODRINTH_API}/project/{pid}"),
                )
                .await
                {
                    let urls = modrinth_gallery_urls(&project.gallery);
                    if !urls.is_empty() {
                        return urls;
                    }
                }
            }
        }
    }

    // 3. Buscar coincidencia en CurseForge (captura 16:9 primero, logo HD como respaldo)
    if let Some(urls) = crate::curseforge::find_curseforge_modpack_cover(client, &clean_name).await
    {
        return urls;
    }

    Vec::new()
}

/// Resuelve y guarda automáticamente las portadas HD oficiales (Modrinth / CurseForge)
/// para instancias existentes que aún no tienen `coverUrl` ni portada local personalizada.
#[tauri::command]
pub async fn hydrate_instance_covers(
    app: AppHandle,
    instance_state: State<'_, InstanceState>,
) -> Result<Vec<Instance>, String> {
    let initial = {
        let _guard = instance_state.lock.lock().await;
        instances::read_all_instances_unlocked(&app).await?
    };

    let missing: Vec<Instance> = initial
        .iter()
        .filter(|inst| inst.cover_path.is_none() && inst.gallery_urls.is_empty())
        .cloned()
        .collect();

    if missing.is_empty() {
        return Ok(initial);
    }

    let client = hardened_http_client(12)?;
    let semaphore = Arc::new(Semaphore::new(4));
    let mut tasks = Vec::with_capacity(missing.len());

    for inst in missing {
        let app_clone = app.clone();
        let client_clone = client.clone();
        let sem = semaphore.clone();
        tasks.push(async move {
            let Ok(_permit) = sem.acquire_owned().await else {
                return (inst.id, Vec::new());
            };
            let resolved = resolve_single_instance_cover(&app_clone, &client_clone, &inst).await;
            (inst.id, resolved)
        });
    }

    let results = join_all(tasks).await;
    let mut updated_any = false;
    for (inst_id, urls) in results {
        if !urls.is_empty() {
            instances::save_instance_gallery(&app, &inst_id, &urls).await;
            updated_any = true;
        }
    }

    if !updated_any {
        return Ok(initial);
    }

    let refreshed = {
        let _guard = instance_state.lock.lock().await;
        instances::read_all_instances_unlocked(&app).await?
    };
    let _ = app.emit("instances-changed", ());
    Ok(refreshed)
}

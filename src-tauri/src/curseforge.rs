use std::collections::HashSet;
use std::io::{Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

use futures_util::future::join_all;
use futures_util::StreamExt;
use keyring::Entry;
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, State};
use tokio::sync::Semaphore;

use crate::content::{
    ContentSearchQuery, ContentState, InstallContentResult, ModpackInstallResult, ModrinthHit,
    ModrinthProjectCompatibility, ModrinthSearchResult, ProjectVersionOption,
};
use crate::downloader;
use crate::instances::{self, InstanceState};
use crate::models::{CreateInstancePayload, InstallProgressEvent, ModLoader};
use crate::security::{
    atomic_write_bytes, hardened_http_client, is_reserved_instance_path, safe_relative_path,
    send_with_retry, validate_https_url, verify_bytes_hash, ALLOWED_CURSEFORGE_HOSTS,
};

const CF_API: &str = "https://api.curseforge.com/v1";
const CF_GAME_MINECRAFT: u32 = 432;
const KEYRING_SERVICE: &str = "com.viscosquad.launcher";
const LEGACY_KEYRING_SERVICE: &str = "com.viscosquad.launcher";
const KEYRING_CF_USER: &str = "curseforge_api_key";
#[cfg(any())]
const DEFAULT_CURSEFORGE_API_KEY: &str =
    "$2a$10$3PsVO.fbzH/f8h4FLZ1b9OA1vfJoXT4IcDFJSsNRw8vy04PAVJXqK";
const MAX_JSON_BYTES: usize = 16 * 1024 * 1024;
const MAX_FILE_BYTES: usize = 256 * 1024 * 1024;

#[derive(Debug, Deserialize)]
struct CfResponse<T> {
    data: T,
}

#[derive(Debug, Deserialize)]
struct CfSearchResponse {
    data: Vec<CfMod>,
    pagination: CfPagination,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CfPagination {
    total_count: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CfMod {
    id: u64,
    class_id: Option<u32>,
    name: String,
    #[serde(default)]
    summary: String,
    #[serde(default)]
    download_count: u64,
    #[serde(default)]
    authors: Vec<CfAuthor>,
    logo: Option<CfAsset>,
    #[serde(default)]
    screenshots: Vec<CfAsset>,
    #[serde(default)]
    latest_files: Vec<CfFile>,
    #[serde(default)]
    latest_files_indexes: Vec<CfFileIndex>,
    links: Option<CfLinks>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CfLinks {
    website_url: Option<String>,
}

#[derive(Debug, Deserialize)]
struct CfAuthor {
    name: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CfAsset {
    url: Option<String>,
}

impl CfAsset {
    fn best_https_url(&self) -> Option<String> {
        self.url
            .as_deref()
            .filter(|u| u.starts_with("https://"))
            .map(|u| u.to_string())
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CfFileIndex {
    game_version: String,
    mod_loader: Option<u32>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CfFile {
    id: u64,
    mod_id: u64,
    #[serde(default)]
    display_name: String,
    file_name: String,
    #[serde(default)]
    file_date: String,
    #[serde(default)]
    release_type: u32, // 1 = release, 2 = beta, 3 = alpha
    download_url: Option<String>,
    #[serde(default)]
    game_versions: Vec<String>,
    #[serde(default)]
    hashes: Vec<CfHash>,
    #[serde(default)]
    dependencies: Vec<CfDependency>,
}

#[derive(Debug, Clone, Deserialize)]
struct CfHash {
    value: String,
    algo: u32, // 1 = SHA-1, 2 = MD5
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CfDependency {
    mod_id: u64,
    relation_type: u32, // 3 = RequiredDependency
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct CfFilesBatchBody {
    file_ids: Vec<u64>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CfManifest {
    minecraft: CfManifestMinecraft,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    overrides: Option<String>,
    #[serde(default)]
    files: Vec<CfManifestFile>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CfManifestMinecraft {
    version: String,
    #[serde(default)]
    mod_loaders: Vec<CfManifestLoader>,
}

#[derive(Debug, Deserialize)]
struct CfManifestLoader {
    id: String,
    #[serde(default)]
    primary: bool,
}

#[derive(Debug, Deserialize)]
struct CfManifestFile {
    #[serde(rename = "projectID")]
    project_id: u64,
    #[serde(rename = "fileID")]
    file_id: u64,
    #[serde(default = "default_true")]
    required: bool,
}

fn default_true() -> bool {
    true
}

fn class_id_from_type(project_type: &str) -> Result<u32, String> {
    match project_type {
        "modpack" => Ok(4471),
        "mod" => Ok(6),
        "resourcepack" => Ok(12),
        "shader" => Ok(6552),
        "datapack" => Ok(6945),
        "world" => Ok(17),
        _ => Err("Tipo de contenido de CurseForge no soportado.".to_string()),
    }
}

fn type_from_class_id(class_id: Option<u32>) -> &'static str {
    match class_id {
        Some(4471) => "modpack",
        Some(6) => "mod",
        Some(12) => "resourcepack",
        Some(6552) => "shader",
        Some(6945) => "datapack",
        Some(17) => "world",
        _ => "mod",
    }
}

fn cf_loader_id(loader: &str) -> Option<u32> {
    match loader.to_ascii_lowercase().as_str() {
        "forge" => Some(1),
        "fabric" => Some(4),
        "quilt" => Some(5),
        "neoforge" => Some(6),
        _ => None,
    }
}

fn loader_from_cf_id(id: u32) -> Option<ModLoader> {
    match id {
        1 => Some(ModLoader::Forge),
        4 => Some(ModLoader::Fabric),
        5 => Some(ModLoader::Quilt),
        6 => Some(ModLoader::NeoForge),
        _ => None,
    }
}

fn parse_manifest_loader(id: &str) -> (ModLoader, Option<String>) {
    let lower = id.to_ascii_lowercase();
    if let Some(ver) = lower.strip_prefix("forge-") {
        (ModLoader::Forge, Some(ver.to_string()))
    } else if let Some(ver) = lower.strip_prefix("fabric-") {
        (ModLoader::Fabric, Some(ver.to_string()))
    } else if let Some(ver) = lower.strip_prefix("neoforge-") {
        (ModLoader::NeoForge, Some(ver.to_string()))
    } else if let Some(ver) = lower.strip_prefix("quilt-") {
        (ModLoader::Quilt, Some(ver.to_string()))
    } else {
        (ModLoader::Vanilla, None)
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

async fn resolve_api_key() -> Result<String, String> {
    let from_keyring = tokio::task::spawn_blocking(|| {
        if let Ok(entry) = Entry::new(KEYRING_SERVICE, KEYRING_CF_USER) {
            if let Ok(key) = entry.get_password() {
                return Some(key);
            }
            // Migración transparente desde el servicio anterior (`com.orbitlauncher.app`)
            if let Some(legacy_key) = Entry::new(LEGACY_KEYRING_SERVICE, KEYRING_CF_USER)
                .ok()
                .and_then(|legacy| legacy.get_password().ok())
            {
                let _ = entry.set_password(&legacy_key);
                return Some(legacy_key);
            }
        }
        None
    })
    .await
    .ok()
    .flatten();

    if let Some(key) = from_keyring {
        let trimmed = key.trim();
        if !trimmed.is_empty() {
            return Ok(trimmed.to_string());
        }
    }

    for env_name in ["ORBYN_CURSEFORGE_API_KEY", "ORBIT_CURSEFORGE_API_KEY"] {
        if let Ok(env_key) = std::env::var(env_name) {
            let trimmed = env_key.trim();
            if !trimmed.is_empty() {
                return Ok(trimmed.to_string());
            }
        }
    }

    Err(
        "Falta la API Key de CurseForge. Configúrala en Ajustes → Opciones predeterminadas."
            .to_string(),
    )
}

#[tauri::command]
pub async fn has_curseforge_api_key() -> Result<bool, String> {
    Ok(resolve_api_key().await.is_ok())
}

#[tauri::command]
pub async fn save_curseforge_api_key(api_key: String) -> Result<bool, String> {
    let trimmed = api_key.trim().to_string();
    if trimmed.len() < 16 || trimmed.len() > 256 || trimmed.contains('\n') || trimmed.contains('\r') {
        return Err("La API Key de CurseForge tiene un formato inválido.".to_string());
    }
    tokio::task::spawn_blocking(move || {
        let entry = Entry::new(KEYRING_SERVICE, KEYRING_CF_USER)
            .map_err(|e| format!("No se pudo acceder al llavero del sistema: {e}"))?;
        entry
            .set_password(&trimmed)
            .map_err(|e| format!("No se pudo guardar la API Key en el llavero: {e}"))
    })
    .await
    .map_err(|e| format!("Error guardando API Key: {e}"))??;
    Ok(true)
}

#[tauri::command]
pub async fn delete_curseforge_api_key() -> Result<bool, String> {
    tokio::task::spawn_blocking(|| {
        let entry = Entry::new(KEYRING_SERVICE, KEYRING_CF_USER)
            .map_err(|e| format!("No se pudo acceder al llavero: {e}"))?;
        let primary_res = match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(true),
            Err(e) => Err(format!("No se pudo eliminar la API Key: {e}")),
        };
        if let Ok(legacy) = Entry::new(LEGACY_KEYRING_SERVICE, KEYRING_CF_USER) {
            let _ = legacy.delete_credential();
        }
        primary_res
    })
    .await
    .map_err(|e| format!("Error eliminando API Key: {e}"))?
}

async fn read_response_limited(resp: reqwest::Response, max_bytes: usize, label: &str) -> Result<Vec<u8>, String> {
    if let Some(len) = resp.content_length() {
        if len as usize > max_bytes {
            return Err(format!("{label} supera el tamaño máximo permitido."));
        }
    }
    let mut stream = resp.bytes_stream();
    let mut buf = Vec::new();
    while let Some(chunk_res) = stream.next().await {
        let chunk = chunk_res.map_err(|e| format!("Error leyendo {label}: {e}"))?;
        if buf.len() + chunk.len() > max_bytes {
            return Err(format!("{label} excedió el tamaño máximo permitido."));
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(buf)
}

async fn cf_get_json<T: serde::de::DeserializeOwned>(
    client: &reqwest::Client,
    api_key: &str,
    url: &str,
) -> Result<T, String> {
    validate_https_url(url, &["api.curseforge.com"])?;
    let resp = send_with_retry(|| {
        client
            .get(url)
            .header("x-api-key", api_key)
            .header("Accept", "application/json")
            .send()
    })
    .await
    .map_err(|e| format!("Error conectando con CurseForge: {e}"))?;
    if resp.status().as_u16() == 403 {
        return Err(
            "CurseForge rechazó la API Key (HTTP 403). Verifica tu clave en Ajustes.".to_string(),
        );
    }
    if !resp.status().is_success() {
        return Err(format!("CurseForge devolvió HTTP {}.", resp.status()));
    }
    let bytes = read_response_limited(resp, MAX_JSON_BYTES, "Respuesta de CurseForge").await?;
    serde_json::from_slice::<T>(&bytes).map_err(|e| format!("JSON de CurseForge inválido: {e}"))
}

async fn cf_post_json<B: Serialize, T: serde::de::DeserializeOwned>(
    client: &reqwest::Client,
    api_key: &str,
    url: &str,
    body: &B,
) -> Result<T, String> {
    validate_https_url(url, &["api.curseforge.com"])?;
    let resp = send_with_retry(|| {
        client
            .post(url)
            .header("x-api-key", api_key)
            .header("Accept", "application/json")
            .json(body)
            .send()
    })
    .await
    .map_err(|e| format!("Error enviando consulta a CurseForge: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("CurseForge devolvió HTTP {}.", resp.status()));
    }
    let bytes = read_response_limited(resp, MAX_JSON_BYTES, "Lote de CurseForge").await?;
    serde_json::from_slice::<T>(&bytes).map_err(|e| format!("JSON de CurseForge inválido: {e}"))
}

/// Descarga un archivo desde ForgeCDN validando cada redirección (máx. 2 saltos) estrictamente
/// contra la lista blanca HTTPS de CurseForge, con streaming acotado y reintentos 429/5xx.
pub(crate) async fn download_cf_cdn_bytes(client: &reqwest::Client, initial_url: &str) -> Result<Vec<u8>, String> {
    let mut current = initial_url.to_string();
    for _ in 0..3 {
        validate_https_url(&current, ALLOWED_CURSEFORGE_HOSTS)?;
        let step_url = current.clone();
        let resp = send_with_retry(|| client.get(&step_url).send())
            .await
            .map_err(|e| format!("Error descargando desde CurseForge CDN: {e}"))?;
        if resp.status().is_redirection() {
            let loc = resp
                .headers()
                .get("location")
                .and_then(|v| v.to_str().ok())
                .ok_or("Redirección sin destino en CurseForge CDN.")?;
            current = loc.to_string();
            continue;
        }
        if !resp.status().is_success() {
            return Err(format!(
                "CurseForge CDN devolvió HTTP {} al descargar archivo.",
                resp.status()
            ));
        }
        return read_response_limited(resp, MAX_FILE_BYTES, "Archivo de CurseForge").await;
    }
    Err("Demasiadas redirecciones descargando desde CurseForge CDN.".to_string())
}

pub(crate) async fn match_viscoland_mods(client: &reqwest::Client, fingerprints: Vec<u32>) -> Result<std::collections::HashMap<String,String>,String> {
    #[derive(Deserialize)]
    struct Match { file: CfFile }
    #[derive(Deserialize)]
    struct Matches { #[serde(rename="exactMatches")] exact: Vec<Match> }
    let key = resolve_api_key().await?;
    let response: CfResponse<Matches> = cf_post_json(client, &key, &format!("{CF_API}/fingerprints/432"),
        &serde_json::json!({"fingerprints":fingerprints})).await?;
    let mut urls = std::collections::HashMap::new();
    for hit in response.data.exact {
        if let Some(hash) = hit.file.hashes.iter().find(|h| h.algo == 1) {
            urls.insert(hash.value.to_ascii_lowercase(), public_cf_file_url(&hit.file)?);
        }
    }
    Ok(urls)
}

fn verify_cf_file_sha1(bytes: &[u8], file: &CfFile) -> Result<(), String> {
    let sha1_hash = file
        .hashes
        .iter()
        .find(|h| h.algo == 1)
        .ok_or_else(|| {
            format!(
                "Archivo de CurseForge sin hash SHA-1 verificable: {}",
                file.file_name
            )
        })?;
    verify_bytes_hash(bytes, &sha1_hash.value, "sha1")
}

/// Some CurseForge responses omit downloadUrl although the exact file is
/// available on the public ForgeCDN. Only resolve API metadata with a valid
/// SHA-1; the downloaded bytes must still pass verify_cf_file_sha1.
fn public_cf_file_url(file: &CfFile) -> Result<String, String> {
    if let Some(url) = file.download_url.as_deref().filter(|url| !url.trim().is_empty()) {
        validate_https_url(url, ALLOWED_CURSEFORGE_HOSTS)?;
        return Ok(url.to_string());
    }
    safe_relative_path(&file.file_name)?;
    if file.id == 0 || file.file_name.contains(['/', '\\']) {
        return Err(format!("Nombre o ID de archivo CurseForge inválido: {}", file.file_name));
    }
    if !file.hashes.iter().any(|hash| {
        hash.algo == 1 && hash.value.len() == 40
            && hash.value.bytes().all(|byte| byte.is_ascii_hexdigit())
    }) {
        return Err(format!("No se puede verificar el archivo {}: falta su SHA-1.", file.file_name));
    }
    let mut url = url::Url::parse("https://mediafilez.forgecdn.net/files/")
        .map_err(|e| e.to_string())?;
    url.path_segments_mut().map_err(|_| "URL de ForgeCDN inválida.")?
        .pop_if_empty()
        .push(&(file.id / 1000).to_string())
        .push(&(file.id % 1000).to_string())
        .push(&file.file_name);
    Ok(url.to_string())
}

fn emit_progress(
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

#[tauri::command]
pub async fn search_curseforge(query: ContentSearchQuery) -> Result<ModrinthSearchResult, String> {
    if query.query.len() > 200 || query.offset > 10_000 {
        return Err("Parámetros de búsqueda inválidos.".to_string());
    }
    let api_key = resolve_api_key().await?;
    let class_id = class_id_from_type(&query.project_type)?;
    let limit = query.limit.unwrap_or(12).clamp(1, 24);

    let mut url = url::Url::parse(&format!("{CF_API}/mods/search")).map_err(|e| e.to_string())?;
    {
        let mut pairs = url.query_pairs_mut();
        pairs.append_pair("gameId", &CF_GAME_MINECRAFT.to_string());
        pairs.append_pair("classId", &class_id.to_string());
        pairs.append_pair("sortField", "2"); // Popularity
        pairs.append_pair("sortOrder", "desc");
        pairs.append_pair("pageSize", &limit.to_string());
        pairs.append_pair("index", &query.offset.to_string());
        if !query.query.trim().is_empty() {
            pairs.append_pair("searchFilter", query.query.trim());
        }
        if !query.version.trim().is_empty() {
            pairs.append_pair("gameVersion", query.version.trim());
        }
        if let Some(loader_id) = cf_loader_id(&query.loader) {
            pairs.append_pair("modLoaderType", &loader_id.to_string());
        }
    }

    let client = hardened_http_client(30)?;
    let raw: CfSearchResponse = cf_get_json(&client, &api_key, url.as_str()).await?;

    let hits = raw
        .data
        .into_iter()
        .map(|m| {
            let gallery: Vec<String> = m
                .screenshots
                .into_iter()
                .filter_map(|s| s.best_https_url())
                .collect();
            let featured_gallery = gallery.first().cloned();
            ModrinthHit {
                versions: m.latest_files_indexes.into_iter()
                    .filter(|idx| cf_loader_id(&query.loader).is_none_or(|ld| idx.mod_loader == Some(ld)))
                    .map(|idx| idx.game_version)
                    .collect(),
                project_id: m.id.to_string(),
                title: m.name,
                description: m.summary,
                icon_url: m.logo.and_then(|l| l.best_https_url()),
                downloads: m.download_count,
                author: m
                    .authors
                    .first()
                    .map(|a| a.name.clone())
                    .unwrap_or_else(|| "CurseForge".to_string()),
                project_type: type_from_class_id(m.class_id).to_string(),
                featured_gallery,
                gallery,
            }
        })
        .collect();

    Ok(ModrinthSearchResult {
        hits,
        total_hits: raw.pagination.total_count,
    })
}

#[tauri::command]
pub async fn list_curseforge_versions(project_id: u64) -> Result<Vec<ProjectVersionOption>, String> {
    let api_key = resolve_api_key().await?;
    let client = hardened_http_client(30)?;
    #[derive(Deserialize)]
    struct Page { data: Vec<CfFile>, pagination: CfPagination }
    let mut files = Vec::new();
    let mut ids = HashSet::new();
    let mut index = 0;
    loop {
        let page: Page = cf_get_json(&client, &api_key,
            &format!("{CF_API}/mods/{project_id}/files?index={index}&pageSize=50")).await?;
        index += page.data.len() as u64;
        let before = files.len();
        files.extend(page.data.into_iter().filter(|f| ids.insert(f.id)));
        if files.len() == before || index >= page.pagination.total_count { break; }
    }
    Ok(files
        .into_iter()
        .map(|f| {
            let mut mc_vers = Vec::new();
            let mut loaders = Vec::new();
            for tag in &f.game_versions {
                let lower = tag.to_ascii_lowercase();
                if matches!(lower.as_str(), "forge" | "fabric" | "neoforge" | "quilt") {
                    loaders.push(tag.clone());
                } else if tag.chars().next().is_some_and(|c| c.is_ascii_digit()) {
                    mc_vers.push(tag.clone());
                }
            }
            let channel = match f.release_type {
                2 => "beta",
                3 => "alpha",
                _ => "release",
            };
            ProjectVersionOption {
                id: f.id.to_string(),
                name: if f.display_name.trim().is_empty() {
                    f.file_name.clone()
                } else {
                    f.display_name
                },
                version_number: f.file_name,
                game_versions: mc_vers,
                loaders,
                channel: channel.to_string(),
                published_at: f.file_date,
            }
        })
        .collect())
}

#[tauri::command]
pub async fn inspect_curseforge_project(
    project_id: u64,
) -> Result<ModrinthProjectCompatibility, String> {
    let api_key = resolve_api_key().await?;
    let client = hardened_http_client(30)?;
    let resp: CfResponse<CfMod> =
        cf_get_json(&client, &api_key, &format!("{CF_API}/mods/{project_id}")).await?;
    let m = resp.data;

    let mut supported_loaders = Vec::new();
    let mut game_versions = Vec::new();
    for idx in &m.latest_files_indexes {
        if let Some(ld) = idx.mod_loader.and_then(loader_from_cf_id) {
            if !supported_loaders.contains(&ld) {
                supported_loaders.push(ld);
            }
        }
        if !game_versions.contains(&idx.game_version) {
            game_versions.push(idx.game_version.clone());
        }
    }

    let recommended_loader = supported_loaders.first().copied();
    let recommended_game_version = game_versions.first().cloned();

    Ok(ModrinthProjectCompatibility {
        project_id: m.id.to_string(),
        title: m.name,
        project_type: type_from_class_id(m.class_id).to_string(),
        supported_loaders,
        game_versions,
        recommended_loader,
        recommended_game_version,
        latest_version_id: m.latest_files.first().map(|f| f.id.to_string()),
    })
}

fn read_cf_manifest(bytes: &[u8]) -> Result<CfManifest, String> {
    let cursor = std::io::Cursor::new(bytes);
    let mut archive =
        zip::ZipArchive::new(cursor).map_err(|e| format!("Modpack CurseForge .zip inválido: {e}"))?;
    if archive.len() > 25_000 {
        return Err("El modpack supera el límite máximo de archivos.".to_string());
    }
    let mut entry = archive
        .by_name("manifest.json")
        .map_err(|_| "El archivo .zip no contiene manifest.json de CurseForge.".to_string())?;
    let mut buf = Vec::new();
    let mut limited = (&mut entry).take((MAX_JSON_BYTES as u64) + 1);
    limited
        .read_to_end(&mut buf)
        .map_err(|e| format!("Error leyendo manifest.json: {e}"))?;
    if buf.len() > MAX_JSON_BYTES {
        return Err("manifest.json supera el límite permitido.".to_string());
    }
    serde_json::from_slice(&buf).map_err(|e| format!("manifest.json inválido: {e}"))
}

fn extract_cf_overrides_to_dir(
    bytes: &[u8],
    overrides_prefix: &str,
    instance_dir: &Path,
) -> Result<usize, String> {
    let cursor = std::io::Cursor::new(bytes);
    let mut archive =
        zip::ZipArchive::new(cursor).map_err(|e| format!("Modpack CurseForge .zip inválido: {e}"))?;
    if archive.len() > 25_000 {
        return Err("El modpack supera el límite máximo de archivos.".to_string());
    }

    let mut total_uncompressed: u64 = 0;
    let mut written: usize = 0;
    let mut buf = [0u8; 32768];

    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("Error leyendo entrada del modpack: {e}"))?;
        let name = entry.name().replace('\\', "/");
        let lower_name = name.to_ascii_lowercase();
        if entry.is_dir()
            || !name.starts_with(overrides_prefix)
            || name.starts_with("__MACOSX/")
            || lower_name.ends_with("/.ds_store")
            || lower_name.ends_with("/thumbs.db")
            || lower_name.ends_with("/desktop.ini")
        {
            continue;
        }
        let rel_str = &name[overrides_prefix.len()..];
        if rel_str.is_empty() {
            continue;
        }
        let rel = safe_relative_path(rel_str)?;
        if is_reserved_instance_path(&rel) {
            continue;
        }

        let target = instance_dir.join(&rel);
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Error creando carpeta override: {e}"))?;
        }
        let mut out = std::fs::File::create(&target)
            .map_err(|e| format!("Error creando override {rel_str}: {e}"))?;
        let mut entry_bytes: u64 = 0;
        loop {
            let n = entry
                .read(&mut buf)
                .map_err(|e| format!("Error descomprimiendo override {rel_str}: {e}"))?;
            if n == 0 {
                break;
            }
            entry_bytes += n as u64;
            total_uncompressed += n as u64;
            if entry_bytes > MAX_FILE_BYTES as u64 || total_uncompressed > 1024 * 1024 * 1024 {
                drop(out);
                let _ = std::fs::remove_file(&target);
                return Err("Los overrides del modpack superan 1 GB.".to_string());
            }
            out.write_all(&buf[..n])
                .map_err(|e| format!("Error escribiendo override {rel_str}: {e}"))?;
        }
        written += 1;
    }

    Ok(written)
}

fn extract_world_zip_safely(bytes: &[u8], dest_world_dir: &Path) -> Result<usize, String> {
    let cursor = std::io::Cursor::new(bytes);
    let mut archive =
        zip::ZipArchive::new(cursor).map_err(|e| format!("Archivo de mundo .zip inválido: {e}"))?;
    if archive.len() > 10_000 {
        return Err("El archivo de mundo supera el límite máximo de archivos.".to_string());
    }

    let mut total_uncompressed: u64 = 0;
    let mut written: usize = 0;
    let mut buf = [0u8; 32768];
    let max_world_bytes: u64 = 512 * 1024 * 1024;

    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("Error leyendo archivo del mundo: {e}"))?;
        let name = entry.name().replace('\\', "/");
        if entry.is_dir()
            || name.is_empty()
            || name.starts_with("__MACOSX/")
            || name.ends_with("/.DS_Store")
        {
            continue;
        }
        let rel = safe_relative_path(&name)?;
        let target = dest_world_dir.join(&rel);
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| format!("Error creando carpeta de mundo: {e}"))?;
        }
        let mut out = std::fs::File::create(&target)
            .map_err(|e| format!("Error escribiendo archivo de mundo: {e}"))?;
        loop {
            let n = entry
                .read(&mut buf)
                .map_err(|e| format!("Error descomprimiendo mundo: {e}"))?;
            if n == 0 {
                break;
            }
            total_uncompressed += n as u64;
            if total_uncompressed > max_world_bytes {
                drop(out);
                let _ = std::fs::remove_file(&target);
                return Err("El mundo descomprimido supera el límite seguro (512 MB).".to_string());
            }
            out.write_all(&buf[..n])
                .map_err(|e| format!("Error guardando mundo: {e}"))?;
        }
        written += 1;
    }

    Ok(written)
}

#[tauri::command]
pub async fn install_curseforge_modpack(
    app: AppHandle,
    instance_state: State<'_, InstanceState>,
    content_state: State<'_, ContentState>,
    project_id: u64,
    file_id: Option<u64>,
    java_path: Option<String>,
) -> Result<ModpackInstallResult, String> {
    let api_key = resolve_api_key().await?;
    let client = hardened_http_client(120)?;

    let mod_resp: CfResponse<CfMod> =
        cf_get_json(&client, &api_key, &format!("{CF_API}/mods/{project_id}")).await?;
    let cf_mod = mod_resp.data;

    let pack_file = if let Some(fid) = file_id {
        let single: CfResponse<CfFile> = cf_get_json(
            &client,
            &api_key,
            &format!("{CF_API}/mods/{project_id}/files/{fid}"),
        )
        .await?;
        single.data
    } else {
        let files_resp: CfResponse<Vec<CfFile>> = cf_get_json(
            &client,
            &api_key,
            &format!("{CF_API}/mods/{project_id}/files?pageSize=15"),
        )
        .await?;
        files_resp
            .data
            .into_iter()
            .find(|f| f.file_name.to_ascii_lowercase().ends_with(".zip") && f.download_url.is_some())
            .ok_or_else(|| {
                "Este modpack de CurseForge no permite descarga directa de su archivo .zip."
                    .to_string()
            })?
    };

    let download_url = pack_file
        .download_url
        .as_deref()
        .ok_or("URL de descarga de modpack ausente.")?;
    let zip_bytes = download_cf_cdn_bytes(&client, download_url).await?;
    verify_cf_file_sha1(&zip_bytes, &pack_file)?;

    install_cf_zip(app, instance_state, content_state, zip_bytes, cf_mod, java_path, false).await
}

pub async fn install_catalog_zip(
    app: AppHandle,
    instance_state: State<'_, InstanceState>,
    content_state: State<'_, ContentState>,
    zip_bytes: Vec<u8>,
    name: String,
) -> Result<ModpackInstallResult, String> {
    let metadata: CfMod = serde_json::from_value(serde_json::json!({ "id": 0, "name": name }))
        .map_err(|e| e.to_string())?;
    install_cf_zip(app, instance_state, content_state, zip_bytes, metadata, None, true).await
}

async fn install_cf_zip(
    app: AppHandle,
    instance_state: State<'_, InstanceState>,
    content_state: State<'_, ContentState>,
    zip_bytes: Vec<u8>,
    cf_mod: CfMod,
    java_path: Option<String>,
    strict: bool,
) -> Result<ModpackInstallResult, String> {
    let api_key = resolve_api_key().await?;
    let client = hardened_http_client(120)?;
    let zip_arc = Arc::new(zip_bytes);
    let zip_for_manifest = zip_arc.clone();
    let manifest = tokio::task::spawn_blocking(move || read_cf_manifest(&zip_for_manifest))
        .await
        .map_err(|e| format!("Error procesando .zip: {e}"))??;
    let overrides_prefix = format!(
        "{}/",
        manifest
            .overrides
            .as_deref()
            .unwrap_or("overrides")
            .trim_matches('/')
    );

    let mc_version = manifest.minecraft.version.clone();
    let primary_loader = manifest
        .minecraft
        .mod_loaders
        .iter()
        .find(|l| l.primary)
        .or_else(|| manifest.minecraft.mod_loaders.first());
    let (loader, loader_version) = primary_loader
        .map(|l| parse_manifest_loader(&l.id))
        .unwrap_or((ModLoader::Vanilla, None));

    let instance_name = if !cf_mod.name.trim().is_empty() {
        cf_mod.name.clone()
    } else {
        manifest
            .name
            .unwrap_or_else(|| format!("{} {}", loader.as_str(), mc_version))
    };

    let created = instances::create_instance_internal(
        &app,
        &instance_state,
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

    // Guardar el logo oficial como icono y las capturas nativas (nunca thumbnails) como galería Hero
    let logo_url = cf_mod.logo.as_ref().and_then(|l| l.best_https_url());
    if let Some(ref url) = logo_url {
        instances::save_instance_icon_from_url(&app, &created.id, url).await;
    }
    let gallery_urls: Vec<String> = cf_mod
        .screenshots
        .iter()
        .filter_map(|s| s.best_https_url()).collect();
    instances::save_instance_gallery(&app, &created.id, &gallery_urls).await;

    let _ = app.emit("instances-changed", ());
    emit_progress(
        &app,
        &created.id,
        "installing",
        &format!("Resolviendo archivos de CurseForge ({} {})", loader.as_str(), mc_version),
        4,
        "manifest.json",
        None,
    );

    {
        let mut active = content_state.active_installs.lock().await;
        active.insert(created.id.clone());
    }

    let instance_dir = instances::instance_dir(&app, &created.id)?;

    let install_result: Result<(usize, usize), String> = async {
        let required_file_ids: Vec<u64> = manifest
            .files
            .iter()
            .filter(|f| f.required)
            .map(|f| f.file_id)
            .collect();

        // Consultar metadatos de archivos en lotes de 50
        let mut cf_files: Vec<CfFile> = Vec::with_capacity(required_file_ids.len());
        for chunk in required_file_ids.chunks(50) {
            let batch: CfResponse<Vec<CfFile>> = cf_post_json(
                &client,
                &api_key,
                &format!("{CF_API}/mods/files"),
                &CfFilesBatchBody {
                    file_ids: chunk.to_vec(),
                },
            )
            .await?;
            cf_files.extend(batch.data);
        }

        if strict && required_file_ids.iter().any(|id| !cf_files.iter().any(|file| file.id == *id)) {
            return Err("CurseForge no devolvió todos los mods requeridos por el pack.".into());
        }
        if strict {
            for file in &mut cf_files {
                file.download_url = Some(public_cf_file_url(file)?);
            }
        }
        let total = cf_files.len();
        let semaphore = Arc::new(Semaphore::new(10));
        let completed = Arc::new(AtomicUsize::new(0));
        let skipped_restricted = Arc::new(AtomicUsize::new(0));
        let mut handles = Vec::with_capacity(total);

        for file in cf_files {
            let Some(url) = file.download_url.clone() else {
                skipped_restricted.fetch_add(1, Ordering::SeqCst);
                continue;
            };
            let clean_name = file.file_name.clone();
            safe_relative_path(&clean_name)?;

            let folder = if clean_name.to_ascii_lowercase().ends_with(".jar") {
                "mods"
            } else {
                "resourcepacks"
            };
            let dest_path = instance_dir.join(folder).join(&clean_name);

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
                let bytes = download_cf_cdn_bytes(&client_clone, &url).await
                    .map_err(|error| format!("No se pudo descargar {clean_name} (CurseForge {}): {error}", file.id))?;
                verify_cf_file_sha1(&bytes, &file)
                    .map_err(|error| format!("Archivo {clean_name}: {error}"))?;
                atomic_write_bytes(&dest_path, &bytes)
                    .await
                    .map_err(|e| format!("Error guardando {}: {e}", clean_name))?;

                let done = completed_clone.fetch_add(1, Ordering::SeqCst) + 1;
                let pct = 6 + ((done as f32 / total.max(1) as f32) * 39.0).round() as u8;
                emit_progress(
                    &app_clone,
                    &inst_id,
                    "installing",
                    &format!("Descargando mods de CurseForge ({done}/{total})"),
                    pct.min(45),
                    &clean_name,
                    None,
                );
                drop(permit);
                Ok::<(), String>(())
            }));
        }

        for joined in join_all(handles).await {
            joined.map_err(|e| format!("Fallo descargando modpack CurseForge: {e}"))??;
        }

        emit_progress(
            &app,
            &created.id,
            "installing",
            "Copiando overrides del modpack",
            47,
            "overrides/",
            None,
        );

        let zip_for_overrides = zip_arc.clone();
        let prefix_clone = overrides_prefix.clone();
        let dir_for_overrides = instance_dir.clone();
        let overrides_written = tokio::task::spawn_blocking(move || {
            extract_cf_overrides_to_dir(&zip_for_overrides, &prefix_clone, &dir_for_overrides)
        })
        .await
        .map_err(|e| format!("Error aplicando overrides de CurseForge: {e}"))??;
        let written = completed.load(Ordering::SeqCst) + overrides_written;

        downloader::install_instance_internal(
            &app,
            &created.id,
            &mc_version,
            loader.as_str(),
            loader_version.as_deref(),
            java_path.as_deref(),
        )
        .await?;

        Ok((written, skipped_restricted.load(Ordering::SeqCst)))
    }
    .await;

    {
        let mut active = content_state.active_installs.lock().await;
        active.remove(&created.id);
    }

    match install_result {
        Ok((files_installed, restricted)) => {
            let refreshed = instances::read_instance_file(&instance_dir).await?;
            let _ = app.emit("instances-changed", ());
            let note = if restricted > 0 {
                format!(" ({restricted} mods restringidos por su autor en CurseForge fueron omitidos).")
            } else {
                String::new()
            };
            Ok(ModpackInstallResult {
                message: format!(
                    "Modpack CurseForge «{}» instalado ({} archivos + {} {}).{}",
                    refreshed.name,
                    files_installed,
                    refreshed.loader.as_str(),
                    refreshed.version,
                    note
                ),
                instance: refreshed,
                files_installed,
            })
        }
        Err(err) => {
            if strict {
                // This directory was created by this installation, never an existing world.
                let _ = tokio::fs::remove_dir_all(&instance_dir).await;
                let _ = app.emit("instances-changed", ());
            }
            emit_progress(
                &app,
                &created.id,
                "error",
                "Error instalando modpack CurseForge",
                0,
                "",
                Some(err.clone()),
            );
            Err(err)
        }
    }
}

async fn install_cf_content_inner(
    app: &AppHandle,
    project_id: u64,
    instance_id: &str,
    mc_version: &str,
    loader: &str,
) -> Result<InstallContentResult, String> {
    let valid_inst_id = instances::validate_instance_id(instance_id)?;
    let api_key = resolve_api_key().await?;
    let client = hardened_http_client(120)?;
    let instance_dir = instances::instance_dir(app, &valid_inst_id)?;

    let mod_resp: CfResponse<CfMod> =
        cf_get_json(&client, &api_key, &format!("{CF_API}/mods/{project_id}")).await?;
    let cf_mod = mod_resp.data;
    let project_type = type_from_class_id(cf_mod.class_id);

    if project_type == "modpack" {
        return Err("Usa install_curseforge_modpack para instalar modpacks automáticamente.".to_string());
    }

    let mut installed_count = 0usize;
    let mut visited: HashSet<u64> = HashSet::new();
    let mut queue: Vec<u64> = vec![project_id];

    while let Some(current_mod_id) = queue.pop() {
        if !visited.insert(current_mod_id) {
            continue;
        }
        if visited.len() > 80 {
            return Err("Demasiadas dependencias de CurseForge.".to_string());
        }

        let mut url = url::Url::parse(&format!("{CF_API}/mods/{current_mod_id}/files"))
            .map_err(|e| e.to_string())?;
        {
            let mut pairs = url.query_pairs_mut();
            pairs.append_pair("gameVersion", mc_version);
            pairs.append_pair("pageSize", "10");
            if project_type == "mod" {
                if let Some(lid) = cf_loader_id(loader) {
                    pairs.append_pair("modLoaderType", &lid.to_string());
                } else {
                    return Err("Esta instancia es Vanilla y necesita Fabric, Forge, NeoForge o Quilt para instalar mods.".to_string());
                }
            }
        }

        let files_resp: CfResponse<Vec<CfFile>> =
            cf_get_json(&client, &api_key, url.as_str()).await?;
        let chosen = files_resp.data.into_iter().next().ok_or_else(|| {
            format!(
                "No existe una versión en CurseForge compatible con Minecraft {mc_version} ({loader})."
            )
        })?;

        let Some(dl_url) = chosen.download_url.clone() else {
            let link = cf_mod
                .links
                .as_ref()
                .and_then(|l| l.website_url.as_deref())
                .unwrap_or("https://www.curseforge.com/minecraft");
            return Err(format!(
                "El autor de «{}» desactivó las descargas de terceros en CurseForge. Descárgalo manualmente en: {link}",
                cf_mod.name
            ));
        };

        let bytes = download_cf_cdn_bytes(&client, &dl_url).await?;
        verify_cf_file_sha1(&bytes, &chosen)?;

        safe_relative_path(&chosen.file_name)?;
        if project_type == "world" && chosen.file_name.to_ascii_lowercase().ends_with(".zip") {
            let raw_stem = Path::new(&chosen.file_name)
                .file_stem()
                .and_then(|s| s.to_str())
                .unwrap_or("world")
                .trim()
                .trim_end_matches('.');
            let stem = if raw_stem.is_empty() { "world" } else { raw_stem };
            let safe_world_dir = safe_relative_path(stem)?;
            let world_dest = instance_dir.join("saves").join(safe_world_dir);
            let extracted = tokio::task::spawn_blocking(move || {
                extract_world_zip_safely(&bytes, &world_dest)
            })
            .await
            .map_err(|e| format!("Error extrayendo mundo: {e}"))??;
            installed_count += extracted.max(1);
        } else {
            let subfolder = match project_type {
                "mod" => "mods",
                "shader" => "shaderpacks",
                "resourcepack" => "resourcepacks",
                "datapack" => "datapacks",
                "world" => "saves",
                _ => "mods",
            };
            let target = instance_dir.join(subfolder).join(&chosen.file_name);
            atomic_write_bytes(&target, &bytes).await?;
            installed_count += 1;
        }

        if project_type == "mod" {
            for dep in &chosen.dependencies {
                if dep.relation_type == 3 && !visited.contains(&dep.mod_id) {
                    queue.push(dep.mod_id);
                }
            }
        }
    }

    Ok(InstallContentResult {
        message: format!("Instalado desde CurseForge ({installed_count} archivos verificados)."),
        files_installed: installed_count,
    })
}

#[tauri::command]
pub async fn install_curseforge_content(
    app: AppHandle,
    state: State<'_, ContentState>,
    project_id: u64,
    instance_id: String,
    version: String,
    loader: String,
) -> Result<InstallContentResult, String> {
    let valid_inst_id = instances::validate_instance_id(&instance_id)?;
    {
        let mut active = state.active_installs.lock().await;
        if !active.insert(valid_inst_id.clone()) {
            return Err("Ya hay otra instalación en curso en esta instancia.".to_string());
        }
    }
    let res = install_cf_content_inner(&app, project_id, &valid_inst_id, &version, &loader).await;
    {
        let mut active = state.active_installs.lock().await;
        active.remove(&valid_inst_id);
    }
    res
}

#[tauri::command]
pub async fn install_cf_mod_with_loader_upgrade(
    app: AppHandle,
    instance_state: State<'_, InstanceState>,
    content_state: State<'_, ContentState>,
    instance_id: String,
    project_id: u64,
    target_loader: ModLoader,
    java_path: Option<String>,
) -> Result<InstallContentResult, String> {
    if target_loader == ModLoader::Vanilla {
        return Err("Selecciona un cargador de mods compatible.".to_string());
    }
    let valid_inst_id = instances::validate_instance_id(&instance_id)?;
    let updated = instances::update_instance_loader_internal(
        &app,
        &instance_state,
        &valid_inst_id,
        target_loader,
        None,
    )
    .await?;
    let _ = app.emit("instances-changed", ());

    downloader::install_instance_internal(
        &app,
        &updated.id,
        &updated.version,
        updated.loader.as_str(),
        None,
        java_path.as_deref(),
    )
    .await?;
    let _ = app.emit("instances-changed", ());

    install_curseforge_content(
        app,
        content_state,
        project_id,
        updated.id,
        updated.version,
        updated.loader.as_str().to_string(),
    )
    .await
}

#[tauri::command]
pub async fn create_compatible_instance_and_install_cf_mod(
    app: AppHandle,
    instance_state: State<'_, InstanceState>,
    content_state: State<'_, ContentState>,
    project_id: u64,
    mc_version: String,
    loader: ModLoader,
    java_path: Option<String>,
) -> Result<ModpackInstallResult, String> {
    if loader == ModLoader::Vanilla {
        return Err("Los mods requieren Fabric, Forge, NeoForge o Quilt.".to_string());
    }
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

    let installed = install_curseforge_content(
        app.clone(),
        content_state,
        project_id,
        created.id.clone(),
        created.version.clone(),
        created.loader.as_str().to_string(),
    )
    .await?;

    let dir = instances::instance_dir(&app, &created.id)?;
    let refreshed = instances::read_instance_file(&dir).await?;
    let _ = app.emit("instances-changed", ());

    Ok(ModpackInstallResult {
        message: format!(
            "Instancia «{}» creada e instalada. {}",
            refreshed.name, installed.message
        ),
        instance: refreshed,
        files_installed: installed.files_installed,
    })
}

/// Busca automáticamente las capturas nativas (16:9) en CurseForge para una instancia
/// de modpack ya instalada que aún no tenga portada guardada.
pub async fn find_curseforge_modpack_cover(
    client: &reqwest::Client,
    query_name: &str,
) -> Option<Vec<String>> {
    let api_key = resolve_api_key().await.ok()?;
    let mut url = url::Url::parse(&format!("{CF_API}/mods/search")).ok()?;
    {
        let mut pairs = url.query_pairs_mut();
        pairs.append_pair("gameId", &CF_GAME_MINECRAFT.to_string());
        pairs.append_pair("classId", "4471");
        pairs.append_pair("sortField", "2");
        pairs.append_pair("sortOrder", "desc");
        pairs.append_pair("pageSize", "6");
        pairs.append_pair("searchFilter", query_name);
    }

    let raw: CfSearchResponse = cf_get_json(client, &api_key, url.as_str()).await.ok()?;
    let mut best_score = 0.0_f32;
    let mut best_match: Option<Vec<String>> = None;

    for m in raw.data {
        let score = crate::content::title_match_score(query_name, &m.name);
        if score >= 0.8 && score > best_score {
            let screenshots: Vec<_> = m.screenshots.iter().filter_map(|s| s.best_https_url()).collect();
            if !screenshots.is_empty() {
                best_score = score;
                best_match = Some(screenshots);
            }
        }
    }

    best_match
}

#[cfg(test)]
mod catalog_download_tests {
    use super::*;

    fn file(id: u64, name: &str) -> CfFile {
        serde_json::from_value(serde_json::json!({
            "id": id, "modId": 1, "fileName": name,
            "hashes": [{"algo": 1, "value": "0123456789012345678901234567890123456789"}]
        })).unwrap()
    }

    #[test]
    fn cdn_url_preserves_file_identity_and_encodes_name() {
        assert_eq!(
            public_cf_file_url(&file(10144385, "entityculling-forge-1.12.3-mc1.20.1.jar")).unwrap(),
            "https://mediafilez.forgecdn.net/files/10144/385/entityculling-forge-1.12.3-mc1.20.1.jar"
        );
        assert_eq!(
            public_cf_file_url(&file(1000001, "pack name+1.jar")).unwrap(),
            "https://mediafilez.forgecdn.net/files/1000/1/pack%20name+1.jar"
        );
    }

    #[test]
    fn rejects_paths_unverified_files_and_untrusted_hosts() {
        assert!(public_cf_file_url(&file(1, "../mod.jar")).is_err());
        assert!(public_cf_file_url(&file(1, "nested/mod.jar")).is_err());
        let mut missing_hash = file(1, "mod.jar");
        missing_hash.hashes.clear();
        assert!(public_cf_file_url(&missing_hash).is_err());
        let mut untrusted = file(1, "mod.jar");
        untrusted.download_url = Some("https://example.com/mod.jar".into());
        assert!(public_cf_file_url(&untrusted).is_err());
    }

    /// Explicit online regression test for the five files in Viscoland.
    #[tokio::test]
    #[ignore = "Downloads approximately 96 MB from the official CDN"]
    async fn viscoland_five_files_download_and_match_sha1() {
        let client = hardened_http_client(120).unwrap();
        let api_key = resolve_api_key().await.unwrap();
        let ids = vec![10144385, 7092533, 7561882, 6259758, 9846404];
        let response: CfResponse<Vec<CfFile>> = cf_post_json(
            &client, &api_key, &format!("{CF_API}/mods/files"),
            &CfFilesBatchBody { file_ids: ids.clone() },
        ).await.unwrap();
        assert_eq!(response.data.len(), ids.len());
        for mut file in response.data {
            assert!(ids.contains(&file.id));
            // Exercise the fallback even if the API later starts returning URLs.
            file.download_url = None;
            let url = public_cf_file_url(&file).unwrap();
            let bytes = download_cf_cdn_bytes(&client, &url).await
                .unwrap_or_else(|error| panic!("{}: {error}", file.file_name));
            verify_cf_file_sha1(&bytes, &file)
                .unwrap_or_else(|error| panic!("{}: {error}", file.file_name));
            println!("Verified {} ({} bytes)", file.file_name, bytes.len());
        }
    }
}

use std::time::Duration;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, State};
use crate::{content::{ContentState, ModpackInstallResult}, instances::InstanceState};

const DEFAULT_CATALOG: &str = "https://raw.githubusercontent.com/Posho07208/RustCraft-Catalog/main/catalog/index.json";
#[derive(Default)]
pub struct CatalogState(pub tokio::sync::Mutex<()>);

fn endpoint() -> &'static str {
    option_env!("ORBYN_CATALOG_URL").unwrap_or(DEFAULT_CATALOG).trim()
}

/// The endpoint belongs to the distributor, never to a catalog entry.
#[tauri::command]
pub async fn fetch_community_catalog() -> Result<Option<serde_json::Value>, String> {
    let endpoint = endpoint();
    if endpoint.is_empty() {
        return Ok(None);
    }
    let url = url::Url::parse(endpoint).map_err(|_| "URL del catálogo inválida.")?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if (url.scheme() != "https" && !(url.scheme() == "http" && local))
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("El catálogo requiere HTTPS (HTTP solo en localhost).".into());
    }
    let bytes = fetch_bytes(url, 1024 * 1024, false).await?;
    serde_json::from_slice(&bytes)
        .map(Some)
        .map_err(|_| "El catálogo no contiene JSON válido.".into())
}

async fn fetch_bytes(url: url::Url, limit: usize, release: bool) -> Result<Vec<u8>, String> {
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(if release { 300 } else { 15 }))
        .user_agent("Orbyn-Community/1.0")
        .redirect(reqwest::redirect::Policy::custom(move |attempt| {
            if release && attempt.previous().len() < 4 && attempt.url().scheme() == "https"
                && matches!(attempt.url().host_str(), Some("github.com" | "release-assets.githubusercontent.com" | "objects.githubusercontent.com")) {
                attempt.follow()
            } else { attempt.stop() }
        }))
        .build()
        .map_err(|e| e.to_string())?;
    let mut response = client.get(url).send().await.map_err(|e| e.to_string())?;
    if !response.status().is_success() {
        return Err(format!("Catálogo no disponible: HTTP {}", response.status()));
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|e| e.to_string())? {
        if bytes.len() + chunk.len() > limit {
            return Err("La descarga supera el límite permitido.".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

#[tauri::command]
pub async fn install_community_pack(
    app: AppHandle,
    instance_state: State<'_, InstanceState>,
    content_state: State<'_, ContentState>,
    catalog_state: State<'_, CatalogState>,
    id: String,
) -> Result<ModpackInstallResult, String> {
    let _guard = catalog_state.0.try_lock().map_err(|_| "Ya se está instalando un modpack de la comunidad.")?;
    if id=="visco-2" && endpoint()==DEFAULT_CATALOG {
        return crate::content::viscoland::install(&app,&instance_state,&content_state).await;
    }
    let catalog = fetch_community_catalog().await?.ok_or("Catálogo no configurado.")?;
    let entries = catalog["modpacks"].as_array().ok_or("Este catálogo no contiene modpacks.")?;
    let entry = entries.iter().find(|e| e["id"].as_str() == Some(id.as_str()) && e["retired"] != true)
        .ok_or("La instancia ya no está disponible.")?;
    let detail = entry["detail"].as_str().ok_or("Falta el detalle del modpack.")?;
    crate::security::safe_relative_path(detail)?;
    let base = url::Url::parse(endpoint()).map_err(|e| e.to_string())?;
    let url = base.join(detail).map_err(|e| e.to_string())?;
    if url.origin() != base.origin() || !url.path().starts_with(base.path().rsplit_once('/').map(|x| x.0).unwrap_or("/")) {
        return Err("Ruta de detalle no permitida.".into());
    }
    let bytes = fetch_bytes(url, 1024 * 1024, false).await?;
    let data: serde_json::Value = serde_json::from_slice(&bytes).map_err(|e| e.to_string())?;
    let version = data["versions"].as_array().and_then(|v| v.iter().find(|v| v["version"] == entry["latest"]["version"]))
        .ok_or("No se encontró la versión publicada.")?;
    if version["format"] != "zip" { return Err("Este instalador requiere un ZIP de CurseForge.".into()); }
    let download = url::Url::parse(version["downloadUrl"].as_str().ok_or("Falta la descarga.")?).map_err(|e| e.to_string())?;
    if download.scheme() != "https" || download.host_str() != Some("github.com")
        || !download.path().starts_with("/Posho07208/RustCraft-Catalog/releases/download/") {
        return Err("El ZIP debe pertenecer a los releases de RustCraft-Catalog.".into());
    }
    let bytes = fetch_bytes(download, 256 * 1024 * 1024, true).await?;
    let expected = version["sha256"].as_str().ok_or("Falta SHA-256.")?;
    if expected.len() != 64 || !hex::encode(Sha256::digest(&bytes)).eq_ignore_ascii_case(expected) {
        return Err("Verificación SHA-256 del modpack fallida.".into());
    }
    crate::curseforge::install_catalog_zip(app, instance_state, content_state, bytes,
        entry["name"].as_str().unwrap_or("Comunidad").to_string()).await
}

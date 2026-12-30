use base64::Engine;
use keyring::Entry;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use tauri::command;

use crate::security::hardened_http_client;

const DEFAULT_APPEARANCE_URL: &str =
    "https://raw.githubusercontent.com/Posho07208/RustCraft-Catalog/main/catalog/appearance.json";
const PUBLISH_API_BASE: &str = "https://api.github.com/repos/Posho07208/RustCraft-Catalog/contents";
const PUBLISH_PATH: &str = "catalog/appearance.json";
const PUBLISH_BRANCH: &str = "main";
const MAX_APPEARANCE_BYTES: usize = 64 * 1024;
const MAX_TOKEN_BYTES: usize = 512;
const KEYRING_SERVICE: &str = "com.viscosquad.launcher";
const KEYRING_APPEARANCE_TOKEN: &str = "github_appearance_sync_token";
const ALLOWED_APPEARANCE_KEYS: &[&str] = &[
    "theme",
    "themePreset",
    "accent",
    "fontFamily",
    "fontScale",
    "backgroundMode",
    "compact",
    "motion",
    "layoutMode",
    "activeHomeBackground",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteAppearance {
    #[serde(default)]
    pub version: u64,
    #[serde(default)]
    pub updated_at: Option<String>,
    #[serde(default)]
    pub updated_by: Option<String>,
    #[serde(default)]
    pub settings: Value,
}

#[derive(Debug, Deserialize)]
struct GitHubContentResponse {
    #[serde(default)]
    sha: Option<String>,
    #[serde(default)]
    content: Option<String>,
    #[serde(default)]
    encoding: Option<String>,
}

fn appearance_endpoint() -> Result<url::Url, String> {
    let raw = std::env::var("VISCO_APPEARANCE_URL")
        .ok()
        .filter(|v| !v.trim().is_empty())
        .unwrap_or_else(|| {
            option_env!("VISCO_APPEARANCE_URL")
                .unwrap_or(DEFAULT_APPEARANCE_URL)
                .to_string()
        });
    let url = url::Url::parse(raw.trim()).map_err(|_| "URL de apariencia remota inválida.")?;
    let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
    if (url.scheme() != "https" && !(url.scheme() == "http" && local))
        || !url.username().is_empty()
        || url.password().is_some()
        || (url.port().is_some() && !local)
    {
        return Err("La apariencia remota requiere HTTPS (HTTP solo en localhost).".to_string());
    }
    Ok(url)
}

fn contents_api_url() -> String {
    format!("{PUBLISH_API_BASE}/{}", PUBLISH_PATH.replace('/', "%2F"))
}

fn clean_short_text(value: &str, max_len: usize) -> String {
    value
        .chars()
        .filter(|c| !c.is_control())
        .take(max_len)
        .collect::<String>()
        .trim()
        .to_string()
}

fn is_hex_color(value: &str) -> bool {
    let bytes = value.as_bytes();
    bytes.len() == 7 && bytes[0] == b'#' && bytes[1..].iter().all(|b| b.is_ascii_hexdigit())
}

fn is_short_token(value: &str, max_len: usize) -> bool {
    !value.is_empty()
        && value.len() <= max_len
        && value
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b' '))
}

/// Filtra la configuración remota a claves estrictamente visuales y con tipos válidos.
fn sanitize_appearance_settings(raw: &Value) -> Value {
    let Some(obj) = raw.as_object() else {
        return Value::Object(Map::new());
    };
    let mut out = Map::new();
    for key in ALLOWED_APPEARANCE_KEYS {
        let Some(value) = obj.get(*key) else {
            continue;
        };
        match *key {
            "fontScale" => {
                if value.as_f64().is_some_and(|v| (0.85..=1.3).contains(&v)) {
                    out.insert(key.to_string(), value.clone());
                }
            }
            "accent" => {
                if let Some(s) = value.as_str() {
                    let trimmed = s.trim();
                    if is_hex_color(trimmed) {
                        out.insert((*key).to_string(), Value::String(trimmed.to_uppercase()));
                    }
                }
            }
            "theme" => {
                if let Some(s) = value.as_str() {
                    let trimmed = s.trim();
                    if matches!(trimmed, "system" | "light" | "dark" | "oled") {
                        out.insert((*key).to_string(), Value::String(trimmed.to_string()));
                    }
                }
            }
            "themePreset" | "fontFamily" | "backgroundMode" | "layoutMode" => {
                if let Some(s) = value.as_str() {
                    let trimmed = s.trim().to_ascii_lowercase();
                    if is_short_token(&trimmed, 32) {
                        out.insert((*key).to_string(), Value::String(trimmed));
                    }
                }
            }
            "compact" | "motion" => {
                if let Some(b) = value.as_bool() {
                    out.insert((*key).to_string(), Value::Bool(b));
                }
            }
            "activeHomeBackground" => match value {
                Value::Null => {
                    out.insert((*key).to_string(), Value::Null);
                }
                Value::String(s) => {
                    let trimmed = s.trim();
                    if is_short_token(trimmed, 120) {
                        out.insert((*key).to_string(), Value::String(trimmed.to_string()));
                    }
                }
                _ => {}
            },
            _ => {}
        }
    }
    Value::Object(out)
}

fn parse_remote_appearance(bytes: &[u8]) -> Result<RemoteAppearance, String> {
    let mut parsed: RemoteAppearance = serde_json::from_slice(bytes)
        .map_err(|_| "La apariencia remota no contiene JSON válido.".to_string())?;
    parsed.settings = sanitize_appearance_settings(&parsed.settings);
    parsed.updated_by = parsed
        .updated_by
        .as_deref()
        .map(|s| clean_short_text(s, 40))
        .filter(|s| !s.is_empty());
    parsed.updated_at = parsed
        .updated_at
        .as_deref()
        .map(|s| clean_short_text(s, 40))
        .filter(|s| !s.is_empty());
    Ok(parsed)
}

async fn read_limited(resp: reqwest::Response, limit: usize, label: &str) -> Result<Vec<u8>, String> {
    if let Some(len) = resp.content_length() {
        if len as usize > limit {
            return Err(format!("{label} supera el tamaño máximo permitido."));
        }
    }
    let mut stream = resp.bytes_stream();
    let mut out = Vec::new();
    use futures_util::StreamExt;
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("Error leyendo {label}: {e}"))?;
        if out.len() + chunk.len() > limit {
            return Err(format!("{label} supera el tamaño máximo permitido."));
        }
        out.extend_from_slice(&chunk);
    }
    Ok(out)
}

async fn fetch_remote_from_endpoint(client: &Client, endpoint: &url::Url) -> Result<Option<Vec<u8>>, String> {
    let resp = client
        .get(endpoint.clone())
        .header("Accept", "application/json")
        .header("Cache-Control", "no-cache")
        .send()
        .await
        .map_err(|e| format!("No se pudo consultar la apariencia remota: {e}"))?;
    if resp.status().as_u16() == 404 {
        return Ok(None);
    }
    if !resp.status().is_success() {
        return Err(format!(
            "El servidor de apariencia remota respondió HTTP {}.",
            resp.status()
        ));
    }
    let bytes = read_limited(resp, MAX_APPEARANCE_BYTES, "La apariencia remota").await?;
    Ok(Some(bytes))
}

/// Descarga la apariencia publicada por el administrador en el catálogo remoto.
/// Devuelve `None` cuando todavía no existe `catalog/appearance.json`.
#[command]
pub async fn fetch_remote_appearance() -> Result<Option<RemoteAppearance>, String> {
    let endpoint = appearance_endpoint()?;
    let client = hardened_http_client(15)?;
    let Some(bytes) = fetch_remote_from_endpoint(&client, &endpoint).await? else {
        return Ok(None);
    };
    let parsed = parse_remote_appearance(&bytes)?;
    Ok(Some(parsed))
}

fn env_publish_token() -> Option<String> {
    for name in ["VISCO_GITHUB_PUBLISH_TOKEN", "GITHUB_TOKEN"] {
        if let Ok(value) = std::env::var(name) {
            let trimmed = value.trim().to_string();
            if !trimmed.is_empty() {
                return Some(trimmed);
            }
        }
    }
    None
}

async fn resolve_publish_token() -> Result<String, String> {
    let from_keyring = tokio::task::spawn_blocking(|| {
        Entry::new(KEYRING_SERVICE, KEYRING_APPEARANCE_TOKEN)
            .ok()
            .and_then(|entry| entry.get_password().ok())
    })
    .await
    .ok()
    .flatten();
    if let Some(token) = from_keyring {
        let trimmed = token.trim().to_string();
        if !trimmed.is_empty() {
            return Ok(trimmed);
        }
    }
    env_publish_token().ok_or_else(|| {
        "Falta el token de administrador de GitHub para publicar la apariencia. Configúralo en Personalización → Apariencia → Sincronización remota."
            .to_string()
    })
}

#[command]
pub async fn has_appearance_sync_token() -> Result<bool, String> {
    let from_keyring = tokio::task::spawn_blocking(|| {
        Entry::new(KEYRING_SERVICE, KEYRING_APPEARANCE_TOKEN)
            .ok()
            .and_then(|entry| entry.get_password().ok())
            .map(|v| !v.trim().is_empty())
            .unwrap_or(false)
    })
    .await
    .unwrap_or(false);
    Ok(from_keyring || env_publish_token().is_some())
}

fn validate_token(token: &str) -> Result<String, String> {
    let trimmed = token.trim().to_string();
    if trimmed.len() < 20
        || trimmed.len() > MAX_TOKEN_BYTES
        || trimmed.bytes().any(|b| b <= 0x20 || b == 0x7f)
    {
        return Err("El token de GitHub tiene un formato inválido.".to_string());
    }
    Ok(trimmed)
}

#[command]
pub async fn save_appearance_sync_token(token: String) -> Result<bool, String> {
    let trimmed = validate_token(&token)?;
    tokio::task::spawn_blocking(move || {
        let entry = Entry::new(KEYRING_SERVICE, KEYRING_APPEARANCE_TOKEN)
            .map_err(|e| format!("No se pudo acceder al llavero: {e}"))?;
        entry
            .set_password(&trimmed)
            .map_err(|e| format!("No se pudo guardar el token en el llavero: {e}"))
    })
    .await
    .map_err(|e| format!("Error guardando el token: {e}"))??;
    Ok(true)
}

#[command]
pub async fn delete_appearance_sync_token() -> Result<bool, String> {
    tokio::task::spawn_blocking(|| {
        let entry = Entry::new(KEYRING_SERVICE, KEYRING_APPEARANCE_TOKEN)
            .map_err(|e| format!("No se pudo acceder al llavero: {e}"))?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(true),
            Err(e) => Err(format!("No se pudo eliminar el token: {e}")),
        }
    })
    .await
    .map_err(|e| format!("Error eliminando el token: {e}"))?
}

fn github_headers(req: reqwest::RequestBuilder, token: &str) -> reqwest::RequestBuilder {
    req.header("Authorization", format!("Bearer {token}"))
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28")
        .header("User-Agent", "ViscoSquad-Admin/1.0")
}

async fn fetch_current_published(
    client: &Client,
    token: &str,
) -> Result<Option<(Option<String>, RemoteAppearance)>, String> {
    let url = format!("{}?ref={}", contents_api_url(), PUBLISH_BRANCH);
    let resp = github_headers(client.get(&url), token)
        .send()
        .await
        .map_err(|e| format!("No se pudo consultar GitHub: {e}"))?;
    if resp.status().as_u16() == 404 {
        return Ok(None);
    }
    if resp.status().as_u16() == 401 || resp.status().as_u16() == 403 {
        return Err(
            "GitHub rechazó el token (HTTP 401/403). Verifica que sea un token con permiso de escritura sobre RustCraft-Catalog."
                .to_string(),
        );
    }
    if !resp.status().is_success() {
        return Err(format!(
            "GitHub respondió HTTP {} al consultar la apariencia publicada.",
            resp.status()
        ));
    }
    let bytes = read_limited(resp, MAX_APPEARANCE_BYTES * 2, "Respuesta de GitHub").await?;
    let info: GitHubContentResponse = serde_json::from_slice(&bytes)
        .map_err(|_| "GitHub devolvió una respuesta inválida.".to_string())?;
    let sha = info.sha.clone();
    let Some(content) = info.content else {
        return Ok(Some((sha, RemoteAppearance {
            version: 0,
            updated_at: None,
            updated_by: None,
            settings: Value::Object(Map::new()),
        })));
    };
    if info
        .encoding
        .as_deref()
        .map(|e| !e.eq_ignore_ascii_case("base64"))
        .unwrap_or(false)
    {
        return Ok(Some((sha, RemoteAppearance {
            version: 0,
            updated_at: None,
            updated_by: None,
            settings: Value::Object(Map::new()),
        })));
    }
    let cleaned: String = content.chars().filter(|c| !c.is_whitespace()).collect();
    let decoded = base64::engine::general_purpose::STANDARD
        .decode(cleaned.as_bytes())
        .map_err(|_| "No se pudo decodificar la apariencia publicada actual.".to_string())?;
    let parsed = parse_remote_appearance(&decoded)?;
    Ok(Some((sha, parsed)))
}

/// Publica la apariencia actual en `catalog/appearance.json` del catálogo de GitHub
/// para que todos los usuarios que usen el launcher la reciban automáticamente.
#[command]
pub async fn publish_remote_appearance(
    settings: Value,
    updated_by: Option<String>,
) -> Result<RemoteAppearance, String> {
    let token = resolve_publish_token().await?;
    let sanitized = sanitize_appearance_settings(&settings);
    if sanitized.as_object().map(|o| o.is_empty()).unwrap_or(true) {
        return Err("No hay ajustes de apariencia válidos para publicar.".to_string());
    }
    let client = hardened_http_client(30)?;
    let current = fetch_current_published(&client, &token).await?;
    let (sha, previous_version) = match current {
        Some((sha, existing)) => (sha, existing.version),
        None => (None, 0),
    };
    let next_version = previous_version.saturating_add(1);
    let updated_at = chrono::Utc::now().to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
    let updated_by = updated_by
        .as_deref()
        .map(|s| clean_short_text(s, 40))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Administrador".to_string());
    let remote = RemoteAppearance {
        version: next_version,
        updated_at: Some(updated_at.clone()),
        updated_by: Some(updated_by.clone()),
        settings: sanitized,
    };
    let payload = json!({
        "version": remote.version,
        "updatedAt": remote.updated_at,
        "updatedBy": remote.updated_by,
        "settings": remote.settings,
    });
    let pretty = serde_json::to_vec_pretty(&payload)
        .map_err(|e| format!("No se pudo serializar la apariencia: {e}"))?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(pretty);
    let mut body = Map::new();
    body.insert(
        "message".to_string(),
        Value::String(format!(
            "appearance: actualizar apariencia remota (v{next_version})"
        )),
    );
    body.insert("content".to_string(), Value::String(encoded));
    body.insert(
        "branch".to_string(),
        Value::String(PUBLISH_BRANCH.to_string()),
    );
    if let Some(sha) = sha {
        body.insert("sha".to_string(), Value::String(sha));
    }

    let resp = github_headers(client.put(contents_api_url()), &token)
        .header("Content-Type", "application/json")
        .json(&Value::Object(body))
        .send()
        .await
        .map_err(|e| format!("No se pudo publicar la apariencia en GitHub: {e}"))?;
    let status = resp.status();
    if !status.is_success() {
        let detail = read_limited(resp, 4096, "Error de GitHub")
            .await
            .ok()
            .and_then(|b| String::from_utf8(b).ok())
            .and_then(|t| serde_json::from_str::<Value>(&t).ok())
            .and_then(|v| v["message"].as_str().map(|s| s.to_string()))
            .unwrap_or_default();
        if status.as_u16() == 409 {
            return Err(
                "La apariencia remota cambió mientras se publicaba (conflicto 409). Intenta de nuevo."
                    .to_string(),
            );
        }
        return Err(format!(
            "GitHub respondió HTTP {}{}",
            status,
            if detail.is_empty() {
                String::new()
            } else {
                format!(": {detail}")
            }
        ));
    }
    Ok(remote)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_only_visual_settings() {
        let raw = json!({
            "theme": "dark",
            "themePreset": "minecraft",
            "accent": "#ff5500",
            "fontFamily": "pixelify",
            "compact": true,
            "motion": "yes",
            "javaPath": "C:/evil",
            "memoryGb": 999,
        });
        let clean = sanitize_appearance_settings(&raw);
        assert_eq!(clean["theme"], "dark");
        assert_eq!(clean["themePreset"], "minecraft");
        assert_eq!(clean["accent"], "#FF5500");
        assert_eq!(clean["fontFamily"], "pixelify");
        assert_eq!(clean["compact"], true);
        assert!(clean.get("motion").is_none());
        assert!(clean.get("javaPath").is_none());
        assert!(clean.get("memoryGb").is_none());
    }

    #[test]
    fn rejects_bad_colors_and_presets() {
        let raw = json!({ "accent": "red", "themePreset": "a/b", "theme": "neon" });
        let clean = sanitize_appearance_settings(&raw);
        assert!(clean.as_object().unwrap().is_empty());
    }
}

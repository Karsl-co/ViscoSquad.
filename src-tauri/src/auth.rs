use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex as StdMutex, OnceLock};
use std::time::Duration;

use chrono::Utc;
use keyring::Entry;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use tauri::webview::WebviewWindowBuilder;
use tauri::{AppHandle, Manager, State, WebviewUrl, WindowEvent};
use tokio::fs;
use tokio::sync::{oneshot, Mutex};
use tokio::time::{sleep, timeout};
use uuid::Uuid;

use crate::models::{Account, AccountKind, AccountsStore, DeviceCodeResponse, MicrosoftTokens};
use crate::security::{atomic_write_bytes, redact_sensitive_log};

static TOKEN_REFRESH_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

const ALLOWED_OAUTH_HOST_SUFFIXES: &[&str] = &[
    "live.com",
    "microsoftonline.com",
    "microsoft.com",
    "msauth.net",
    "msftauth.net",
];

const KEYRING_SERVICE: &str = "com.viscosquad.launcher";
const LEGACY_KEYRING_SERVICE: &str = "com.viscosquad.launcher";
const MS_DEVICE_CODE_URL: &str =
    "https://login.microsoftonline.com/consumers/oauth2/v2.0/devicecode";
const MS_TOKEN_URL: &str = "https://login.microsoftonline.com/consumers/oauth2/v2.0/token";
const LIVE_CLIENT_ID: &str = "00000000402b5328";
const LIVE_REDIRECT_URI: &str = "https://login.live.com/oauth20_desktop.srf";
const LIVE_SCOPE: &str = "service::user.auth.xboxlive.com::MBI_SSL";
const LIVE_AUTH_URL: &str = "https://login.live.com/oauth20_authorize.srf?client_id=00000000402b5328&response_type=code&scope=service%3A%3Auser.auth.xboxlive.com%3A%3AMBI_SSL&redirect_uri=https%3A%2F%2Flogin.live.com%2Foauth20_desktop.srf&cobrandid=8058f65d-ce06-4c30-9559-473c9275a65d&prompt=select_account";
const LIVE_TOKEN_URL: &str = "https://login.live.com/oauth20_token.srf";
const XBL_AUTH_URL: &str = "https://user.auth.xboxlive.com/user/authenticate";
const XSTS_AUTH_URL: &str = "https://xsts.auth.xboxlive.com/xsts/authorize";
const MC_LOGIN_URL: &str = "https://api.minecraftservices.com/authentication/login_with_xbox";
const MC_PROFILE_URL: &str = "https://api.minecraftservices.com/minecraft/profile";
const MS_SCOPES: &str = "XboxLive.signin offline_access";

pub struct AuthState {
    pub lock: Mutex<()>,
    pub webview_login_lock: Mutex<()>,
    pub cancel_device_login: Arc<AtomicBool>,
}

impl Default for AuthState {
    fn default() -> Self {
        Self {
            lock: Mutex::new(()),
            webview_login_lock: Mutex::new(()),
            cancel_device_login: Arc::new(AtomicBool::new(false)),
        }
    }
}

fn validate_account_id(id: &str) -> Result<(), String> {
    let valid_uuid = Uuid::parse_str(id).is_ok();
    let valid_hex32 = id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit());
    if !valid_uuid && !valid_hex32 {
        return Err("Identificador de cuenta inválido.".to_string());
    }
    Ok(())
}

fn is_allowed_oauth_url(url: &url::Url) -> bool {
    if url.as_str() == "about:blank" {
        return true;
    }
    if url.scheme() != "https" {
        return false;
    }
    let Some(host) = url.host_str() else {
        return false;
    };
    ALLOWED_OAUTH_HOST_SUFFIXES.iter().any(|allowed| {
        host.eq_ignore_ascii_case(allowed)
            || host
                .to_ascii_lowercase()
                .ends_with(&format!(".{allowed}"))
    })
}

#[derive(Debug, Deserialize)]
struct RawDeviceCodeResponse {
    device_code: String,
    user_code: String,
    verification_uri: String,
    expires_in: u64,
    #[serde(default = "default_poll_interval")]
    interval: u64,
    #[serde(default)]
    message: String,
}

fn default_poll_interval() -> u64 {
    5
}

#[derive(Debug, Deserialize)]
struct MsTokenSuccess {
    access_token: String,
    #[serde(default)]
    refresh_token: String,
}

#[derive(Debug, Deserialize)]
struct MsTokenError {
    error: String,
    #[serde(default)]
    error_description: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "PascalCase")]
struct XblAuthRequest {
    properties: XblAuthProperties,
    relying_party: String,
    token_type: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "PascalCase")]
struct XblAuthProperties {
    auth_method: String,
    site_name: String,
    rps_ticket: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "PascalCase")]
struct XstsAuthRequest {
    properties: XstsAuthProperties,
    relying_party: String,
    token_type: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "PascalCase")]
struct XstsAuthProperties {
    sandbox_id: String,
    user_tokens: Vec<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "PascalCase")]
struct XboxAuthResponse {
    token: String,
    display_claims: XboxDisplayClaims,
}

#[derive(Debug, Deserialize)]
struct XboxDisplayClaims {
    xui: Vec<XboxXui>,
}

#[derive(Debug, Deserialize)]
struct XboxXui {
    uhs: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "PascalCase")]
struct XstsErrorResponse {
    #[serde(default)]
    x_err: u64,
    #[serde(default)]
    message: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct McLoginRequest {
    identity_token: String,
}

#[derive(Debug, Deserialize)]
struct McLoginResponse {
    access_token: String,
    expires_in: i64,
}

#[derive(Debug, Deserialize)]
struct McProfileResponse {
    id: String,
    name: String,
}

fn build_http_client() -> Result<Client, String> {
    Client::builder()
        .user_agent(crate::security::ORBYN_USER_AGENT)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| format!("No se pudo inicializar el cliente HTTP: {e}"))
}

fn resolve_client_id(override_id: Option<String>) -> Result<String, String> {
    if let Some(id) = override_id {
        let trimmed = id.trim();
        if !trimmed.is_empty() {
            return Ok(trimmed.to_string());
        }
    }
    for env_name in ["ORBYN_MSA_CLIENT_ID", "ORBIT_MSA_CLIENT_ID"] {
        if let Ok(env_id) = std::env::var(env_name) {
            let trimmed = env_id.trim();
            if !trimmed.is_empty() {
                return Ok(trimmed.to_string());
            }
        }
    }
    for compile_opt in [option_env!("ORBYN_MSA_CLIENT_ID"), option_env!("ORBIT_MSA_CLIENT_ID")] {
        if let Some(compile_id) = compile_opt {
            let trimmed = compile_id.trim();
            if !trimmed.is_empty() {
                return Ok(trimmed.to_string());
            }
        }
    }
    Err(
        "Falta el Client ID de Microsoft Azure (ORBYN_MSA_CLIENT_ID). Configura tu Client ID con flujo de dispositivo habilitado o inicia sesión con una cuenta local."
            .to_string(),
    )
}

fn validate_offline_username(username: &str) -> Result<String, String> {
    let trimmed = username.trim();
    if trimmed.len() < 3 || trimmed.len() > 16 {
        return Err("El nombre de jugador debe tener entre 3 y 16 caracteres.".to_string());
    }
    if !trimmed
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        return Err(
            "El nombre de jugador solo puede contener letras, números y guiones bajos.".to_string(),
        );
    }
    Ok(trimmed.to_string())
}

fn accounts_file_path(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("No se pudo resolver app_data_dir: {e}"))?;
    Ok(base.join("accounts.json"))
}

async fn load_store(app: &AppHandle) -> Result<AccountsStore, String> {
    let path = accounts_file_path(app)?;
    match fs::read_to_string(&path).await {
        Ok(raw) => serde_json::from_str::<AccountsStore>(&raw)
            .map_err(|e| format!("El archivo accounts.json está corrupto: {e}")),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(AccountsStore::default()),
        Err(err) => Err(format!("No se pudo leer accounts.json: {err}")),
    }
}

async fn save_store_atomic(app: &AppHandle, store: &AccountsStore) -> Result<(), String> {
    let path = accounts_file_path(app)?;
    let serialized = serde_json::to_string_pretty(store)
        .map_err(|e| format!("No se pudieron serializar las cuentas: {e}"))?;
    atomic_write_bytes(&path, serialized.as_bytes()).await
}

const KEYRING_CHUNK_CHARS: usize = 900;
const KEYRING_MAX_CHUNKS: usize = 16;

#[derive(Debug, Serialize, Deserialize)]
struct KeyringChunkManifest {
    #[serde(rename = "__chunks")]
    chunks: usize,
}

fn keyring_account_key(account_id: &str) -> String {
    format!("msa_tokens_{account_id}")
}

fn keyring_chunk_key(base_key: &str, index: usize) -> String {
    format!("{base_key}__c{index}")
}

fn cleanup_keyring_chunks(base_key: &str, from_index: usize) {
    for idx in from_index..KEYRING_MAX_CHUNKS {
        if let Ok(chunk_entry) = Entry::new(KEYRING_SERVICE, &keyring_chunk_key(base_key, idx)) {
            let _ = chunk_entry.delete_credential();
        }
    }
}

async fn save_tokens_to_keyring(
    account_id: String,
    mut tokens: MicrosoftTokens,
) -> Result<(), String> {
    // `ms_access_token` solo se usa durante el login inicial; omitirlo reduce ~1.4 KB el secreto
    tokens.ms_access_token.clear();

    tokio::task::spawn_blocking(move || {
        let base_key = keyring_account_key(&account_id);
        let entry = Entry::new(KEYRING_SERVICE, &base_key)
            .map_err(|e| format!("No se pudo acceder al llavero del sistema: {e}"))?;
        let payload = serde_json::to_string(&tokens)
            .map_err(|e| format!("No se pudieron serializar los tokens: {e}"))?;

        let chars: Vec<char> = payload.chars().collect();
        if chars.len() <= KEYRING_CHUNK_CHARS {
            cleanup_keyring_chunks(&base_key, 0);
            return entry
                .set_password(&payload)
                .map_err(|e| format!("No se pudieron guardar los tokens en el llavero: {e}"));
        }

        let chunks: Vec<String> = chars
            .chunks(KEYRING_CHUNK_CHARS)
            .map(|c| c.iter().collect())
            .collect();
        if chunks.len() > KEYRING_MAX_CHUNKS {
            return Err("Los tokens de sesión superan el tamaño máximo permitido.".to_string());
        }

        for (idx, chunk) in chunks.iter().enumerate() {
            let chunk_entry = Entry::new(KEYRING_SERVICE, &keyring_chunk_key(&base_key, idx))
                .map_err(|e| format!("No se pudo acceder al llavero del sistema: {e}"))?;
            chunk_entry
                .set_password(chunk)
                .map_err(|e| format!("No se pudieron guardar los tokens en el llavero: {e}"))?;
        }
        cleanup_keyring_chunks(&base_key, chunks.len());

        let manifest = serde_json::to_string(&KeyringChunkManifest {
            chunks: chunks.len(),
        })
        .map_err(|e| format!("No se pudo serializar el manifiesto del llavero: {e}"))?;
        entry
            .set_password(&manifest)
            .map_err(|e| format!("No se pudieron guardar los tokens en el llavero: {e}"))
    })
    .await
    .map_err(|e| format!("Error de hilo al guardar en el llavero: {e}"))?
}

async fn load_tokens_from_keyring(account_id: String) -> Result<MicrosoftTokens, String> {
    tokio::task::spawn_blocking(move || {
        let key = keyring_account_key(&account_id);
        let entry = Entry::new(KEYRING_SERVICE, &key)
            .map_err(|e| format!("No se pudo acceder al llavero del sistema: {e}"))?;

        let raw_payload = match entry.get_password() {
            Ok(p) => p,
            Err(primary_err) => {
                // Migración transparente desde el servicio anterior (`com.orbitlauncher.app`)
                let legacy_payload = Entry::new(LEGACY_KEYRING_SERVICE, &key)
                    .ok()
                    .and_then(|legacy| legacy.get_password().ok());
                match legacy_payload {
                    Some(p) => {
                        let _ = entry.set_password(&p);
                        p
                    }
                    None => {
                        return Err(format!(
                            "No hay sesión Microsoft guardada en el llavero: {primary_err}"
                        ));
                    }
                }
            }
        };

        let full_payload = if let Ok(manifest) =
            serde_json::from_str::<KeyringChunkManifest>(&raw_payload)
        {
            if manifest.chunks == 0 || manifest.chunks > KEYRING_MAX_CHUNKS {
                return Err("Los fragmentos del llavero son inválidos.".to_string());
            }
            let mut combined = String::new();
            for idx in 0..manifest.chunks {
                let chunk_entry = Entry::new(KEYRING_SERVICE, &keyring_chunk_key(&key, idx))
                    .map_err(|e| format!("No se pudo acceder al llavero del sistema: {e}"))?;
                let part = chunk_entry.get_password().map_err(|e| {
                    format!("Falta un fragmento de sesión en el llavero ({idx}): {e}")
                })?;
                combined.push_str(&part);
            }
            combined
        } else {
            raw_payload
        };

        serde_json::from_str::<MicrosoftTokens>(&full_payload)
            .map_err(|e| format!("Los tokens del llavero son inválidos: {e}"))
    })
    .await
    .map_err(|e| format!("Error de hilo al leer el llavero: {e}"))?
}

async fn delete_tokens_from_keyring(account_id: String) -> Result<(), String> {
    tokio::task::spawn_blocking(move || {
        let key = keyring_account_key(&account_id);
        let entry = Entry::new(KEYRING_SERVICE, &key)
            .map_err(|e| format!("No se pudo acceder al llavero del sistema: {e}"))?;
        let primary_res = match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(format!("No se pudieron eliminar los tokens del llavero: {e}")),
        };
        cleanup_keyring_chunks(&key, 0);
        if let Ok(legacy) = Entry::new(LEGACY_KEYRING_SERVICE, &key) {
            let _ = legacy.delete_credential();
        }
        primary_res
    })
    .await
    .map_err(|e| format!("Error de hilo al limpiar el llavero: {e}"))?
}

fn translate_xsts_error(x_err: u64, fallback: &str) -> String {
    match x_err {
        2148916233 => {
            "Esta cuenta de Microsoft no tiene un perfil de Xbox Live. Crea uno en xbox.com e inténtalo de nuevo.".to_string()
        }
        2148916235 => "Xbox Live no está disponible en tu región.".to_string(),
        2148916236 | 2148916237 => {
            "Esta cuenta requiere verificación de edad en Xbox Live.".to_string()
        }
        2148916238 => {
            "La cuenta pertenece a un menor de edad y debe añadirse a una familia Microsoft."
                .to_string()
        }
        _ if !fallback.is_empty() => format!("Error XSTS ({x_err}): {fallback}"),
        _ => format!("Error de autorización XSTS ({x_err})."),
    }
}

async fn authenticate_xbl(
    client: &Client,
    rps_ticket: String,
) -> Result<reqwest::Response, String> {
    let xbl_payload = XblAuthRequest {
        properties: XblAuthProperties {
            auth_method: "RPS".to_string(),
            site_name: "user.auth.xboxlive.com".to_string(),
            rps_ticket,
        },
        relying_party: "http://auth.xboxlive.com".to_string(),
        token_type: "JWT".to_string(),
    };

    client
        .post(XBL_AUTH_URL)
        .header("Accept", "application/json")
        .json(&xbl_payload)
        .send()
        .await
        .map_err(|e| format!("Error al conectar con Xbox Live: {e}"))
}

async fn exchange_microsoft_for_minecraft(
    client: &Client,
    ms_access_token: String,
    ms_refresh_token: String,
    client_id: String,
    auth_flow: String,
) -> Result<(Account, MicrosoftTokens), String> {
    // 1. Autenticar con Xbox Live (XBL)
    // Para tokens Live MBI_SSL (00000000402b5328) se usa `t=<token>` (con respaldo automático a `d=<token>`).
    let (primary_ticket, fallback_ticket) = if auth_flow == "live_webview" {
        (
            format!("t={ms_access_token}"),
            format!("d={ms_access_token}"),
        )
    } else {
        (
            format!("d={ms_access_token}"),
            format!("t={ms_access_token}"),
        )
    };

    let mut xbl_resp = authenticate_xbl(client, primary_ticket).await?;
    if xbl_resp.status().as_u16() == 400 {
        xbl_resp = authenticate_xbl(client, fallback_ticket).await?;
    }

    if !xbl_resp.status().is_success() {
        return Err(format!(
            "Xbox Live rechazó la autenticación (HTTP {}).",
            xbl_resp.status()
        ));
    }

    let xbl: XboxAuthResponse = xbl_resp
        .json()
        .await
        .map_err(|e| format!("Respuesta inválida de Xbox Live: {e}"))?;
    let uhs = xbl
        .display_claims
        .xui
        .first()
        .map(|entry| entry.uhs.clone())
        .ok_or_else(|| "Xbox Live no devolvió el identificador UHS.".to_string())?;

    // 2. Obtener token XSTS para Minecraft Services
    let xsts_payload = XstsAuthRequest {
        properties: XstsAuthProperties {
            sandbox_id: "RETAIL".to_string(),
            user_tokens: vec![xbl.token],
        },
        relying_party: "rp://api.minecraftservices.com/".to_string(),
        token_type: "JWT".to_string(),
    };

    let xsts_resp = client
        .post(XSTS_AUTH_URL)
        .header("Accept", "application/json")
        .json(&xsts_payload)
        .send()
        .await
        .map_err(|e| format!("Error al conectar con XSTS: {e}"))?;

    if !xsts_resp.status().is_success() {
        let status = xsts_resp.status();
        if let Ok(err_body) = xsts_resp.json::<XstsErrorResponse>().await {
            return Err(translate_xsts_error(err_body.x_err, &err_body.message));
        }
        return Err(format!("XSTS rechazó la solicitud (HTTP {status})."));
    }

    let xsts: XboxAuthResponse = xsts_resp
        .json()
        .await
        .map_err(|e| format!("Respuesta inválida de XSTS: {e}"))?;

    // 3. Intercambiar token XSTS por token de acceso de Minecraft
    let mc_login_resp = client
        .post(MC_LOGIN_URL)
        .json(&McLoginRequest {
            identity_token: format!("XBL3.0 x={uhs};{}", xsts.token),
        })
        .send()
        .await
        .map_err(|e| format!("Error al iniciar sesión en Minecraft Services: {e}"))?;

    if !mc_login_resp.status().is_success() {
        let status = mc_login_resp.status();
        let err_text = mc_login_resp.text().await.unwrap_or_default();
        if status.as_u16() == 403 && err_text.contains("Invalid app registration") {
            return Err(
                "Tu Azure Client ID aún no cuenta con la aprobación de Mojang/Minecraft para autenticación de terceros (aka.ms/AppRegInfo). Registra la aprobación o usa un Client ID autorizado."
                    .to_string(),
            );
        }
        let safe_err = redact_sensitive_log(&err_text, &[]);
        return Err(format!(
            "Minecraft Services rechazó el inicio de sesión (HTTP {status}): {}",
            safe_err.chars().take(240).collect::<String>()
        ));
    }

    let mc_login: McLoginResponse = mc_login_resp
        .json()
        .await
        .map_err(|e| format!("Respuesta inválida de Minecraft Services: {e}"))?;

    // 4. Comprobar titularidad y obtener perfil de Minecraft Java
    let profile_resp = client
        .get(MC_PROFILE_URL)
        .bearer_auth(&mc_login.access_token)
        .send()
        .await
        .map_err(|e| format!("Error al consultar el perfil de Minecraft: {e}"))?;

    if profile_resp.status().as_u16() == 404 {
        return Err(
            "Esta cuenta de Microsoft no tiene una licencia de Minecraft: Java Edition."
                .to_string(),
        );
    }
    if !profile_resp.status().is_success() {
        return Err(format!(
            "No se pudo obtener el perfil de Minecraft (HTTP {}).",
            profile_resp.status()
        ));
    }

    let profile: McProfileResponse = profile_resp
        .json()
        .await
        .map_err(|e| format!("Perfil de Minecraft inválido: {e}"))?;

    let now = Utc::now().timestamp();
    let account = Account {
        id: profile.id,
        username: profile.name,
        kind: AccountKind::Microsoft,
        created_at: now * 1000,
    };

    let tokens = MicrosoftTokens {
        ms_access_token,
        ms_refresh_token,
        mc_access_token: mc_login.access_token,
        expires_at: now + mc_login.expires_in,
        client_id,
        auth_flow,
    };

    Ok((account, tokens))
}

pub async fn get_account_by_id(app: &AppHandle, account_id: &str) -> Result<Account, String> {
    let store = load_store(app).await?;
    store
        .accounts
        .into_iter()
        .find(|a| a.id == account_id)
        .ok_or_else(|| "La cuenta seleccionada no existe.".to_string())
}

/// Obtiene un token de acceso válido de Minecraft desde el llavero cifrado del sistema.
/// Si el token está próximo a caducar (o `force_refresh` es true), lo renueva automáticamente
/// usando `refresh_token`. Esta función solo se utiliza internamente desde Rust (`launcher.rs` y `skins.rs`).
pub async fn get_valid_minecraft_token(account_id: &str) -> Result<String, String> {
    get_minecraft_token_inner(account_id, false).await
}

/// Fuerza la renovación inmediata del token de Minecraft (útil si Mojang devuelve HTTP 401
/// antes de la expiración local calculada).
pub async fn force_refresh_minecraft_token(account_id: &str) -> Result<String, String> {
    get_minecraft_token_inner(account_id, true).await
}

async fn get_minecraft_token_inner(account_id: &str, force_refresh: bool) -> Result<String, String> {
    validate_account_id(account_id)?;
    let _refresh_guard = TOKEN_REFRESH_LOCK
        .get_or_init(|| Mutex::new(()))
        .lock()
        .await;
    let tokens = load_tokens_from_keyring(account_id.to_string()).await?;
    let now = Utc::now().timestamp();
    if !force_refresh && tokens.expires_at > now + 300 {
        return Ok(tokens.mc_access_token);
    }

    if tokens.ms_refresh_token.is_empty() {
        return Err(
            "La sesión Microsoft ha caducado y no tiene token de renovación. Vuelve a iniciar sesión."
                .to_string(),
        );
    }

    let client = build_http_client()?;
    let is_live_webview =
        tokens.auth_flow == "live_webview" || tokens.client_id == LIVE_CLIENT_ID;

    let resp = if is_live_webview {
        client
            .post(LIVE_TOKEN_URL)
            .form(&[
                ("client_id", LIVE_CLIENT_ID),
                ("grant_type", "refresh_token"),
                ("refresh_token", tokens.ms_refresh_token.as_str()),
                ("redirect_uri", LIVE_REDIRECT_URI),
                ("scope", LIVE_SCOPE),
            ])
            .send()
            .await
            .map_err(|e| format!("No se pudo renovar el token de Microsoft: {e}"))?
    } else {
        client
            .post(MS_TOKEN_URL)
            .form(&[
                ("client_id", tokens.client_id.as_str()),
                ("grant_type", "refresh_token"),
                ("refresh_token", tokens.ms_refresh_token.as_str()),
                ("scope", MS_SCOPES),
            ])
            .send()
            .await
            .map_err(|e| format!("No se pudo renovar el token de Microsoft: {e}"))?
    };

    if !resp.status().is_success() {
        return Err(format!(
            "Microsoft rechazó la renovación de sesión (HTTP {}). Vuelve a iniciar sesión.",
            resp.status()
        ));
    }

    let refreshed: MsTokenSuccess = resp
        .json()
        .await
        .map_err(|e| format!("Respuesta de renovación inválida: {e}"))?;
    let next_refresh = if refreshed.refresh_token.is_empty() {
        tokens.ms_refresh_token
    } else {
        refreshed.refresh_token
    };

    let next_flow = if is_live_webview {
        "live_webview".to_string()
    } else {
        "azure_device".to_string()
    };

    let (account, updated_tokens) = exchange_microsoft_for_minecraft(
        &client,
        refreshed.access_token,
        next_refresh,
        tokens.client_id,
        next_flow,
    )
    .await?;

    if account.id != account_id {
        return Err("La sesión renovada no coincide con el perfil seleccionado.".to_string());
    }

    let fresh_mc_token = updated_tokens.mc_access_token.clone();
    save_tokens_to_keyring(account.id, updated_tokens).await?;
    Ok(fresh_mc_token)
}

#[tauri::command]
pub async fn list_accounts(
    app: AppHandle,
    state: State<'_, AuthState>,
) -> Result<AccountsStore, String> {
    let _guard = state.lock.lock().await;
    load_store(&app).await
}

#[tauri::command]
pub async fn get_active_account(
    app: AppHandle,
    state: State<'_, AuthState>,
) -> Result<Option<Account>, String> {
    let _guard = state.lock.lock().await;
    let store = load_store(&app).await?;
    let active = store
        .active_account_id
        .as_deref()
        .and_then(|id| store.accounts.iter().find(|a| a.id == id))
        .or_else(|| store.accounts.first())
        .cloned();
    Ok(active)
}

#[tauri::command]
pub async fn set_active_account(
    app: AppHandle,
    state: State<'_, AuthState>,
    account_id: String,
) -> Result<AccountsStore, String> {
    let _guard = state.lock.lock().await;
    let mut store = load_store(&app).await?;
    if !store.accounts.iter().any(|a| a.id == account_id) {
        return Err("La cuenta seleccionada no existe.".to_string());
    }
    store.active_account_id = Some(account_id);
    save_store_atomic(&app, &store).await?;
    Ok(store)
}

#[tauri::command]
pub async fn create_offline_account(
    app: AppHandle,
    state: State<'_, AuthState>,
    username: String,
) -> Result<AccountsStore, String> {
    let clean_name = validate_offline_username(&username)?;
    let _guard = state.lock.lock().await;
    let mut store = load_store(&app).await?;

    if store
        .accounts
        .iter()
        .any(|a| a.username.eq_ignore_ascii_case(&clean_name))
    {
        return Err(format!(
            "Ya existe una cuenta con el nombre «{clean_name}»."
        ));
    }

    let account = Account {
        id: Uuid::new_v4().to_string(),
        username: clean_name,
        kind: AccountKind::Offline,
        created_at: Utc::now().timestamp_millis(),
    };
    store.active_account_id = Some(account.id.clone());
    store.accounts.push(account);
    save_store_atomic(&app, &store).await?;
    Ok(store)
}

#[tauri::command]
pub async fn remove_account(
    app: AppHandle,
    state: State<'_, AuthState>,
    account_id: String,
) -> Result<AccountsStore, String> {
    validate_account_id(&account_id)?;
    let _guard = state.lock.lock().await;
    let mut store = load_store(&app).await?;
    let existing = store
        .accounts
        .iter()
        .find(|a| a.id == account_id)
        .cloned()
        .ok_or_else(|| "La cuenta no existe.".to_string())?;

    if existing.kind == AccountKind::Microsoft {
        delete_tokens_from_keyring(existing.id).await?;
    }

    store.accounts.retain(|a| a.id != account_id);
    if store.active_account_id.as_deref() == Some(account_id.as_str()) {
        store.active_account_id = store.accounts.first().map(|a| a.id.clone());
    }
    save_store_atomic(&app, &store).await?;
    Ok(store)
}

#[tauri::command]
pub async fn start_microsoft_device_login(
    client_id: Option<String>,
) -> Result<DeviceCodeResponse, String> {
    let resolved_client_id = resolve_client_id(client_id)?;
    let client = build_http_client()?;

    let resp = client
        .post(MS_DEVICE_CODE_URL)
        .form(&[
            ("client_id", resolved_client_id.as_str()),
            ("scope", MS_SCOPES),
        ])
        .send()
        .await
        .map_err(|e| format!("No se pudo iniciar Microsoft OAuth (Device Code): {e}"))?;

    if !resp.status().is_success() {
        let status = resp.status();
        let detail = redact_sensitive_log(&resp.text().await.unwrap_or_default(), &[]);
        return Err(format!(
            "Microsoft rechazó la solicitud de código de dispositivo (HTTP {status}): {}",
            detail.chars().take(240).collect::<String>()
        ));
    }

    let raw: RawDeviceCodeResponse = resp
        .json()
        .await
        .map_err(|e| format!("Respuesta Device Code inválida: {e}"))?;

    Ok(DeviceCodeResponse {
        device_code: raw.device_code,
        user_code: raw.user_code,
        verification_uri: raw.verification_uri,
        expires_in: raw.expires_in,
        interval: raw.interval.max(3),
        message: raw.message,
    })
}

#[tauri::command]
pub async fn login_microsoft_webview(
    app: AppHandle,
    state: State<'_, AuthState>,
) -> Result<AccountsStore, String> {
    let _webview_guard = state
        .webview_login_lock
        .try_lock()
        .map_err(|_| "Ya hay una ventana de inicio de sesión de Microsoft abierta.".to_string())?;

    // Cerrar cualquier ventana residual previa de login Microsoft
    if let Some(existing) = app.get_webview_window("microsoft-login") {
        let _ = existing.close();
        sleep(Duration::from_millis(120)).await;
    }

    let oauth_state = Uuid::new_v4().to_string();
    let mut auth_url = url::Url::parse(LIVE_AUTH_URL)
        .map_err(|e| format!("No se pudo construir la URL de Microsoft Login: {e}"))?;
    auth_url
        .query_pairs_mut()
        .append_pair("state", &oauth_state);

    let (tx, rx) = oneshot::channel::<Result<String, String>>();
    let sender = Arc::new(StdMutex::new(Some(tx)));
    let sender_nav = sender.clone();
    let sender_close = sender.clone();
    let expected_state = oauth_state;

    let popup = WebviewWindowBuilder::new(
        &app,
        "microsoft-login",
        WebviewUrl::External(auth_url),
    )
    .title("Iniciar sesión en ViscoSquad")
    .inner_size(520.0, 680.0)
    .min_inner_size(420.0, 560.0)
    .center()
    .resizable(true)
    .decorations(true)
    .focused(true)
    .on_navigation(move |nav_url| {
        if !is_allowed_oauth_url(nav_url) {
            return false;
        }
        if nav_url.host_str() == Some("login.live.com")
            && nav_url.path() == "/oauth20_desktop.srf"
        {
            let mut auth_code: Option<String> = None;
            let mut auth_error: Option<String> = None;
            let mut auth_error_desc: Option<String> = None;
            let mut received_state: Option<String> = None;
            for (k, v) in nav_url.query_pairs() {
                match k.as_ref() {
                    "code" => auth_code = Some(v.into_owned()),
                    "error" => auth_error = Some(v.into_owned()),
                    "error_description" => auth_error_desc = Some(v.into_owned()),
                    "state" => received_state = Some(v.into_owned()),
                    _ => {}
                }
            }
            if let Ok(mut guard) = sender_nav.lock() {
                if let Some(tx_inner) = guard.take() {
                    if let Some(err) = auth_error {
                        let msg = if err == "access_denied" {
                            "Inicio de sesión cancelado por el usuario.".to_string()
                        } else if let Some(desc) = auth_error_desc {
                            format!("Microsoft devolvió un error ({err}): {desc}")
                        } else {
                            format!("Microsoft devolvió un error: {err}")
                        };
                        let _ = tx_inner.send(Err(msg));
                    } else if received_state.as_deref() != Some(expected_state.as_str()) {
                        let _ = tx_inner.send(Err(
                            "Validación de estado OAuth fallida. Intenta iniciar sesión nuevamente."
                                .to_string(),
                        ));
                    } else if let Some(code) = auth_code {
                        let _ = tx_inner.send(Ok(code));
                    } else {
                        let _ = tx_inner.send(Err(
                            "Microsoft no devolvió el código de autorización.".to_string(),
                        ));
                    }
                }
            }
            return false;
        }
        true
    })
    .build()
    .map_err(|e| format!("No se pudo abrir la ventana de Microsoft: {e}"))?;

    popup.on_window_event(move |event| {
        if matches!(
            event,
            WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed
        ) {
            if let Ok(mut guard) = sender_close.lock() {
                if let Some(tx_inner) = guard.take() {
                    let _ = tx_inner.send(Err("Inicio de sesión Microsoft cancelado.".to_string()));
                }
            }
        }
    });

    let code_result = match timeout(Duration::from_secs(600), rx).await {
        Ok(Ok(res)) => res,
        Ok(Err(_)) => Err("Inicio de sesión Microsoft cancelado.".to_string()),
        Err(_) => Err("El tiempo de espera para iniciar sesión expiró.".to_string()),
    };

    if let Some(win) = app.get_webview_window("microsoft-login") {
        let _ = win.close();
    }

    let auth_code = code_result?;
    let client = build_http_client()?;

    let token_resp = client
        .post(LIVE_TOKEN_URL)
        .form(&[
            ("client_id", LIVE_CLIENT_ID),
            ("code", auth_code.as_str()),
            ("grant_type", "authorization_code"),
            ("redirect_uri", LIVE_REDIRECT_URI),
            ("scope", LIVE_SCOPE),
        ])
        .send()
        .await
        .map_err(|e| format!("Error intercambiando el código de Microsoft: {e}"))?;

    if !token_resp.status().is_success() {
        let status = token_resp.status();
        let detail = redact_sensitive_log(&token_resp.text().await.unwrap_or_default(), &[]);
        return Err(format!(
            "Microsoft rechazó el intercambio de token (HTTP {status}): {}",
            detail.chars().take(240).collect::<String>()
        ));
    }

    let ms_tokens: MsTokenSuccess = token_resp
        .json()
        .await
        .map_err(|e| format!("Respuesta OAuth de Microsoft inválida: {e}"))?;

    let (account, secure_tokens) = exchange_microsoft_for_minecraft(
        &client,
        ms_tokens.access_token,
        ms_tokens.refresh_token,
        LIVE_CLIENT_ID.to_string(),
        "live_webview".to_string(),
    )
    .await?;

    save_tokens_to_keyring(account.id.clone(), secure_tokens).await?;

    let _guard = state.lock.lock().await;
    let mut store = load_store(&app).await?;
    if let Some(existing) = store.accounts.iter_mut().find(|a| a.id == account.id) {
        existing.username = account.username.clone();
    } else {
        store.accounts.push(account.clone());
    }
    store.active_account_id = Some(account.id);
    save_store_atomic(&app, &store).await?;
    Ok(store)
}

#[tauri::command]
pub async fn cancel_microsoft_device_login(
    app: AppHandle,
    state: State<'_, AuthState>,
) -> Result<(), String> {
    state.cancel_device_login.store(true, Ordering::SeqCst);
    if let Some(win) = app.get_webview_window("microsoft-login") {
        let _ = win.close();
    }
    Ok(())
}

#[tauri::command]
pub async fn complete_microsoft_device_login(
    app: AppHandle,
    state: State<'_, AuthState>,
    device_code: String,
    interval: u64,
    expires_in: u64,
    client_id: Option<String>,
) -> Result<AccountsStore, String> {
    state.cancel_device_login.store(false, Ordering::SeqCst);
    let cancel_flag = state.cancel_device_login.clone();
    let resolved_client_id = resolve_client_id(client_id)?;
    let client = build_http_client()?;

    let mut poll_interval = interval.clamp(3, 30);
    let deadline = Utc::now().timestamp() + (expires_in.clamp(30, 900) as i64);

    let ms_tokens: MsTokenSuccess = loop {
        if cancel_flag.load(Ordering::SeqCst) {
            return Err("Inicio de sesión Microsoft cancelado.".to_string());
        }
        if Utc::now().timestamp() >= deadline {
            return Err(
                "El código de inicio de sesión ha caducado. Solicita uno nuevo.".to_string(),
            );
        }

        for _ in 0..poll_interval {
            if cancel_flag.load(Ordering::SeqCst) {
                return Err("Inicio de sesión Microsoft cancelado.".to_string());
            }
            sleep(Duration::from_secs(1)).await;
        }

        let resp = client
            .post(MS_TOKEN_URL)
            .form(&[
                ("grant_type", "urn:ietf:params:oauth:grant-type:device_code"),
                ("client_id", resolved_client_id.as_str()),
                ("device_code", device_code.as_str()),
            ])
            .send()
            .await
            .map_err(|e| format!("Error consultando el estado de Microsoft OAuth: {e}"))?;

        if resp.status().is_success() {
            break resp
                .json::<MsTokenSuccess>()
                .await
                .map_err(|e| format!("Token OAuth inválido: {e}"))?;
        }

        let err_body: MsTokenError = resp
            .json()
            .await
            .map_err(|e| format!("Respuesta de error OAuth inválida: {e}"))?;

        match err_body.error.as_str() {
            "authorization_pending" => continue,
            "slow_down" => {
                poll_interval = (poll_interval + 5).min(30);
                continue;
            }
            "authorization_declined" => {
                return Err("Inicio de sesión cancelado por el usuario.".to_string());
            }
            "expired_token" => {
                return Err(
                    "El código de dispositivo ha expirado. Vuelve a intentarlo.".to_string(),
                );
            }
            other => {
                return Err(format!(
                    "Error de autenticación Microsoft ({other}): {}",
                    err_body.error_description
                ));
            }
        }
    };

    let (account, secure_tokens) = exchange_microsoft_for_minecraft(
        &client,
        ms_tokens.access_token,
        ms_tokens.refresh_token,
        resolved_client_id,
        "azure_device".to_string(),
    )
    .await?;

    save_tokens_to_keyring(account.id.clone(), secure_tokens).await?;

    let _guard = state.lock.lock().await;
    let mut store = load_store(&app).await?;
    if let Some(existing) = store.accounts.iter_mut().find(|a| a.id == account.id) {
        existing.username = account.username.clone();
    } else {
        store.accounts.push(account.clone());
    }
    store.active_account_id = Some(account.id);
    save_store_atomic(&app, &store).await?;
    Ok(store)
}

#[tauri::command]
pub async fn refresh_account_session(
    app: AppHandle,
    state: State<'_, AuthState>,
    account_id: String,
) -> Result<bool, String> {
    validate_account_id(&account_id)?;
    let account = {
        let _guard = state.lock.lock().await;
        get_account_by_id(&app, &account_id).await?
    };
    if account.kind != AccountKind::Microsoft {
        return Err("Solo las cuentas Microsoft admiten renovación de sesión.".to_string());
    }
    let _token = get_valid_minecraft_token(&account_id).await?;
    Ok(true)
}

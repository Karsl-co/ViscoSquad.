use std::cmp::Ordering as CmpOrdering;
#[cfg(target_os = "windows")]
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_updater::UpdaterExt;
use tokio::fs::{self, File};
use tokio::io::AsyncWriteExt;
use tokio::sync::Mutex;

use crate::security::{
    hardened_http_client, is_valid_hex, send_with_retry, validate_https_url, ALLOWED_UPDATER_HOSTS,
    ORBYN_USER_AGENT,
};

const ORBYN_MANIFEST_URL: &str = "https://orblrch.lat/api/launcher/latest.json";
const GITHUB_RELEASES_LATEST_URL: &str =
    match option_env!("ORBYN_RELEASE_API") {
        Some(url) => url,
        None => "https://api.github.com/repos/Karsl-co/Orbyn/releases/latest",
    };
const GITHUB_RELEASES_LATEST_PAGE: &str =
    match option_env!("ORBYN_RELEASE_PAGE") {
        Some(url) => url,
        None => "https://github.com/Karsl-co/Orbyn/releases/latest",
    };
const FALLBACK_DOWNLOAD_URL: &str = "https://orblrch.lat/#descargas";
const MAX_UPDATER_BINARY_BYTES: u64 = 200 * 1024 * 1024; // 200 MB
const MAX_CHECKSUMS_BYTES: usize = 256 * 1024; // 256 KB

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DirectUpdateKind {
    NsisSetup,
    MsiPackage,
    PortableExe,
}

#[derive(Debug, Clone)]
pub struct PendingDirectUpdate {
    pub version: String,
    pub asset_name: String,
    pub download_url: String,
    pub checksums_url: Option<String>,
    pub kind: DirectUpdateKind,
}

#[derive(Default)]
pub struct UpdaterState {
    pub downloading: AtomicBool,
    pub pending_direct: Mutex<Option<PendingDirectUpdate>>,
}

struct DownloadLockGuard<'a>(&'a AtomicBool);

impl Drop for DownloadLockGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LauncherUpdateInfo {
    pub available: bool,
    pub current_version: String,
    pub version: Option<String>,
    pub notes: Option<String>,
    pub date: Option<String>,
    pub can_auto_install: bool,
    pub release_url: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdaterProgressEvent {
    pub stage: String,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub percent: u8,
    pub version: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Deserialize)]
struct RemoteLatestManifest {
    version: String,
    #[serde(default)]
    notes: Option<String>,
    #[serde(default)]
    pub_date: Option<String>,
}

#[derive(Debug, Deserialize)]
struct GitHubReleaseAsset {
    name: String,
    browser_download_url: String,
}

#[derive(Debug, Deserialize)]
struct GitHubReleaseApi {
    tag_name: String,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    published_at: Option<String>,
    #[serde(default)]
    html_url: Option<String>,
    #[serde(default)]
    assets: Vec<GitHubReleaseAsset>,
}

fn parse_semver_tuple(raw: &str) -> Option<(u64, u64, u64)> {
    let trimmed = raw.trim().trim_start_matches(['v', 'V']);
    let core = trimmed.split(['-', '+']).next().unwrap_or(trimmed);
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    Some((major, minor, patch))
}

fn is_newer_version(candidate: &str, current: &str) -> bool {
    match (parse_semver_tuple(candidate), parse_semver_tuple(current)) {
        (Some(cand), Some(cur)) => cand.cmp(&cur) == CmpOrdering::Greater,
        _ => false,
    }
}

fn build_orbyn_updater(
    app: &AppHandle,
    timeout_secs: u64,
) -> Result<tauri_plugin_updater::Updater, String> {
    app.updater_builder()
        .header("User-Agent", ORBYN_USER_AGENT)
        .map_err(|e| format!("No se pudo configurar el encabezado User-Agent del actualizador: {e}"))?
        .timeout(Duration::from_secs(timeout_secs))
        .build()
        .map_err(|e| format!("{e}"))
}

fn friendly_updater_error(raw: &str) -> String {
    let lower = raw.to_ascii_lowercase();
    if lower.contains("os error 3")
        || lower.contains("cannot find the path")
        || lower.contains("encontrar la ruta")
    {
        "No se pudo acceder a la ruta del ejecutable actual para actualizar.".to_string()
    } else if lower.contains("signature") || lower.contains("pubkey") || lower.contains("minisign")
    {
        "La firma criptográfica de la actualización no coincide.".to_string()
    } else if lower.contains("404") || lower.contains("not found") {
        "Todavía no hay una nueva versión publicada en el servidor de actualizaciones.".to_string()
    } else if lower.contains("timeout") || lower.contains("timed out") {
        "Tiempo de espera agotado al consultar actualizaciones. Inténtalo de nuevo más tarde."
            .to_string()
    } else if lower.contains("dns")
        || lower.contains("connect")
        || lower.contains("network")
        || lower.contains("error sending request")
    {
        "No se pudo conectar con el servidor de actualizaciones.".to_string()
    } else {
        format!("No se pudo completar la actualización: {raw}")
    }
}

#[cfg(target_os = "windows")]
fn is_running_portable_windows() -> bool {
    let Ok(exe) = std::env::current_exe() else {
        return false;
    };
    let lower_path = exe.to_string_lossy().to_ascii_lowercase();
    if lower_path.contains("\\program files\\") || lower_path.contains("\\appdata\\local\\orbyn") {
        return false;
    }
    if let Some(parent) = exe.parent() {
        if parent.join("uninstall.exe").exists() {
            return false;
        }
    }
    exe.file_name()
        .and_then(|n| n.to_str())
        .map(|n| n.eq_ignore_ascii_case("orbyn-launcher.exe"))
        .unwrap_or(false)
}

#[cfg(not(target_os = "windows"))]
fn is_running_portable_windows() -> bool {
    false
}

fn select_direct_update_asset(
    version: &str,
    assets: &[GitHubReleaseAsset],
) -> Option<PendingDirectUpdate> {
    if !cfg!(target_os = "windows") {
        return None;
    }

    let checksums_url = assets
        .iter()
        .find(|a| {
            let n = a.name.to_ascii_lowercase();
            n == "checksums-sha256.txt" || n == "sha256sums.txt"
        })
        .map(|a| a.browser_download_url.clone());

    let nsis = assets.iter().find(|a| {
        let n = a.name.to_ascii_lowercase();
        n.ends_with("-setup.exe") && n.contains("x64")
    });
    let msi = assets.iter().find(|a| {
        let n = a.name.to_ascii_lowercase();
        n.ends_with(".msi") && n.contains("x64")
    });
    let portable = assets
        .iter()
        .find(|a| a.name.eq_ignore_ascii_case("orbyn-launcher.exe"));

    let chosen: Option<(&GitHubReleaseAsset, DirectUpdateKind)> = if is_running_portable_windows() {
        portable
            .map(|a| (a, DirectUpdateKind::PortableExe))
            .or_else(|| nsis.map(|a| (a, DirectUpdateKind::NsisSetup)))
            .or_else(|| msi.map(|a| (a, DirectUpdateKind::MsiPackage)))
    } else {
        nsis.map(|a| (a, DirectUpdateKind::NsisSetup))
            .or_else(|| msi.map(|a| (a, DirectUpdateKind::MsiPackage)))
            .or_else(|| portable.map(|a| (a, DirectUpdateKind::PortableExe)))
    };

    let (asset, kind) = chosen?;
    if validate_https_url(&asset.browser_download_url, ALLOWED_UPDATER_HOSTS).is_err() {
        return None;
    }
    let valid_checksums = checksums_url
        .filter(|u| validate_https_url(u, ALLOWED_UPDATER_HOSTS).is_ok());

    Some(PendingDirectUpdate {
        version: version.to_string(),
        asset_name: asset.name.clone(),
        download_url: asset.browser_download_url.clone(),
        checksums_url: valid_checksums,
        kind,
    })
}

async fn follow_allowed_redirects(
    client: &reqwest::Client,
    initial_url: &str,
) -> Result<reqwest::Response, String> {
    let mut current = initial_url.to_string();
    for _ in 0..4u8 {
        validate_https_url(&current, ALLOWED_UPDATER_HOSTS)?;
        let step_url = current.clone();
        let resp = send_with_retry(|| client.get(&step_url).send()).await?;
        if resp.status().is_redirection() {
            let loc = resp
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|v| v.to_str().ok())
                .ok_or_else(|| "Redirección de descarga sin destino.".to_string())?;
            let resolved = url::Url::parse(&step_url)
                .and_then(|base| base.join(loc))
                .map(|u| u.to_string())
                .map_err(|_| "URL de redirección inválida.".to_string())?;
            current = resolved;
            continue;
        }
        return Ok(resp);
    }
    Err("Demasiadas redirecciones al descargar la actualización.".to_string())
}

fn parse_sha256_for_asset(checksums_text: &str, asset_name: &str) -> Option<String> {
    for line in checksums_text.lines() {
        let tokens: Vec<&str> = line.split_whitespace().collect();
        if tokens.len() < 2 {
            continue;
        }
        let mut found_hash: Option<&str> = None;
        let mut matched_file = false;
        for tok in tokens {
            let clean = tok.trim_start_matches('*');
            if is_valid_hex(clean, 64) {
                found_hash = Some(clean);
            } else {
                let base = clean.rsplit(['/', '\\']).next().unwrap_or(clean);
                if base.eq_ignore_ascii_case(asset_name) {
                    matched_file = true;
                }
            }
        }
        if matched_file {
            if let Some(hash) = found_hash {
                return Some(hash.to_ascii_lowercase());
            }
        }
    }
    None
}

/// Respaldo sin límite de cuota de API: consulta `releases/latest` (HTTP 302) en GitHub
/// y construye las URLs directas verificadas SHA-256 para la versión más reciente.
async fn check_github_redirect_fallback(
    client: &reqwest::Client,
    current_version: &str,
) -> Option<(LauncherUpdateInfo, Option<PendingDirectUpdate>)> {
    if validate_https_url(GITHUB_RELEASES_LATEST_PAGE, ALLOWED_UPDATER_HOSTS).is_err() {
        return None;
    }
    let resp = send_with_retry(|| client.get(GITHUB_RELEASES_LATEST_PAGE).send())
        .await
        .ok()?;
    if !resp.status().is_redirection() {
        return None;
    }
    let loc = resp
        .headers()
        .get(reqwest::header::LOCATION)
        .and_then(|v| v.to_str().ok())?;
    let tag_part = loc.rsplit('/').next()?.trim();
    let clean_ver = tag_part.trim_start_matches(['v', 'V']).to_string();
    if !is_newer_version(&clean_ver, current_version) {
        return None;
    }

    let tag = format!("v{clean_ver}");
    let base = format!("https://github.com/Karsl-co/orbyn-releases/releases/download/{tag}");
    let checksums_url = Some(format!("{base}/checksums-sha256.txt"))
        .filter(|u| validate_https_url(u, ALLOWED_UPDATER_HOSTS).is_ok());

    let pending = if cfg!(target_os = "windows") {
        let (asset_name, kind) = if is_running_portable_windows() {
            ("orbyn-launcher.exe".to_string(), DirectUpdateKind::PortableExe)
        } else {
            (
                format!("Orbyn-Launcher_{clean_ver}_x64-setup.exe"),
                DirectUpdateKind::NsisSetup,
            )
        };
        let download_url = format!("{base}/{asset_name}");
        if validate_https_url(&download_url, ALLOWED_UPDATER_HOSTS).is_ok() {
            Some(PendingDirectUpdate {
                version: clean_ver.clone(),
                asset_name,
                download_url,
                checksums_url,
                kind,
            })
        } else {
            None
        }
    } else {
        None
    };

    let can_auto = pending.is_some();
    let info = LauncherUpdateInfo {
        available: true,
        current_version: current_version.to_string(),
        version: Some(clean_ver),
        notes: Some("Nueva versión oficial de Orbyn Launcher disponible.".to_string()),
        date: None,
        can_auto_install: can_auto,
        release_url: Some(format!(
            "https://github.com/Karsl-co/orbyn-releases/releases/tag/{tag}"
        )),
        error: None,
    };
    Some((info, pending))
}

/// Comprobación HTTP rápida y segura contra `Karsl-co/orbyn-releases` y `orblrch.lat`.
/// En Windows detecta el instalador oficial y habilita instalación automática directa dentro del launcher.
async fn check_http_fallback(
    current_version: &str,
) -> Result<Option<(LauncherUpdateInfo, Option<PendingDirectUpdate>)>, String> {
    let client = hardened_http_client(10)?;

    // 1. Consultar última Release pública en Karsl-co/orbyn-releases (contiene instaladores + checksums-sha256.txt)
    if validate_https_url(GITHUB_RELEASES_LATEST_URL, ALLOWED_UPDATER_HOSTS).is_ok() {
        let gh_res = send_with_retry(|| {
            client
                .get(GITHUB_RELEASES_LATEST_URL)
                .header("Accept", "application/vnd.github+json")
                .send()
        })
        .await;

        if let Ok(resp) = gh_res {
            if resp.status().as_u16() == 404 {
                return Ok(None);
            }
            if resp.status().is_success() {
                if let Ok(rel) = resp.json::<GitHubReleaseApi>().await {
                    let clean_ver = rel
                        .tag_name
                        .trim()
                        .trim_start_matches(['v', 'V'])
                        .to_string();

                    if is_newer_version(&clean_ver, current_version) {
                        let pending = select_direct_update_asset(&clean_ver, &rel.assets);
                        let can_auto = pending.is_some();
                        let excerpt = rel.body.map(|b| {
                            let first_line = b
                                .lines()
                                .map(str::trim)
                                .find(|l| {
                                    !l.is_empty() && !l.starts_with('#') && !l.starts_with("```")
                                })
                                .unwrap_or("Nueva versión oficial de Orbyn Launcher disponible.");
                            first_line.chars().take(180).collect::<String>()
                        });
                        let info = LauncherUpdateInfo {
                            available: true,
                            current_version: current_version.to_string(),
                            version: Some(clean_ver),
                            notes: excerpt,
                            date: rel.published_at,
                            can_auto_install: can_auto,
                            release_url: rel
                                .html_url
                                .filter(|u| {
                                    u.starts_with("https://github.com/Karsl-co/orbyn-releases")
                                })
                                .or_else(|| Some(FALLBACK_DOWNLOAD_URL.to_string())),
                            error: None,
                        };
                        return Ok(Some((info, pending)));
                    }
                    return Ok(None);
                }
            }
        }
    }

    // 2. Respaldo sin límite de tasa API: redirección directa de GitHub releases/latest
    if let Some(found) = check_github_redirect_fallback(&client, current_version).await {
        return Ok(Some(found));
    }

    // 3. Respaldo terciario: manifiesto en orblrch.lat
    validate_https_url(ORBYN_MANIFEST_URL, ALLOWED_UPDATER_HOSTS)?;
    let resp = send_with_retry(|| client.get(ORBYN_MANIFEST_URL).send()).await?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {} al consultar actualizaciones.", resp.status()));
    }
    let manifest: RemoteLatestManifest = resp
        .json()
        .await
        .map_err(|e| format!("Respuesta inválida del servidor de versiones: {e}"))?;
    let clean_ver = manifest
        .version
        .trim()
        .trim_start_matches(['v', 'V'])
        .to_string();
    if is_newer_version(&clean_ver, current_version) {
        return Ok(Some((
            LauncherUpdateInfo {
                available: true,
                current_version: current_version.to_string(),
                version: Some(clean_ver),
                notes: manifest.notes,
                date: manifest.pub_date,
                can_auto_install: false,
                release_url: Some(FALLBACK_DOWNLOAD_URL.to_string()),
                error: None,
            },
            None,
        )));
    }

    Ok(None)
}

/// Limpia archivos temporales de actualizaciones previas al iniciar el launcher
/// (respaldos `.old`/`.new` del modo portable en Windows y paquetes descargados en caché).
pub fn cleanup_previous_update(app: &AppHandle) {
    #[cfg(target_os = "windows")]
    if let Ok(current_exe) = std::env::current_exe() {
        for suffix in [".old", ".new"] {
            let mut candidate = current_exe.as_os_str().to_os_string();
            candidate.push(suffix);
            let path = PathBuf::from(candidate);
            if path.exists() {
                let _ = std::fs::remove_file(&path);
            }
        }
    }

    if let Ok(app_data) = app.path().app_data_dir() {
        let updates_dir = app_data.join("updates");
        if let Ok(entries) = std::fs::read_dir(&updates_dir) {
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_file() {
                    let _ = std::fs::remove_file(&path);
                }
            }
        }
    }
}

#[cfg(target_os = "windows")]
fn strip_win_extended_prefix(path: &std::path::Path) -> PathBuf {
    let raw = path.to_string_lossy();
    if let Some(stripped) = raw.strip_prefix(r"\\?\") {
        if !stripped.starts_with("UNC\\") {
            return PathBuf::from(stripped);
        }
    }
    path.to_path_buf()
}

/// Aplica la actualización verificada SHA-256 en Windows de forma 100% nativa en Rust
/// (sin PowerShell, sin scripts `.ps1`/`.bat` y sin ventanas ocultas).
#[cfg(target_os = "windows")]
fn apply_windows_update(installer_path: &std::path::Path, kind: DirectUpdateKind) -> Result<(), String> {
    let clean_inst = strip_win_extended_prefix(installer_path);

    match kind {
        DirectUpdateKind::PortableExe => {
            let current_exe = std::env::current_exe()
                .map_err(|e| format!("No se pudo detectar el ejecutable actual: {e}"))?;
            let clean_current = strip_win_extended_prefix(&current_exe);

            let mut old_os = clean_current.as_os_str().to_os_string();
            old_os.push(".old");
            let old_exe = PathBuf::from(old_os);

            let mut staged_os = clean_current.as_os_str().to_os_string();
            staged_os.push(".new");
            let staged_exe = PathBuf::from(staged_os);

            let _ = std::fs::remove_file(&old_exe);
            let _ = std::fs::remove_file(&staged_exe);

            // 1. Copiar primero al mismo volumen para validar permisos antes de mover el binario actual
            std::fs::copy(&clean_inst, &staged_exe).map_err(|e| {
                format!(
                    "No se pudo copiar la nueva versión junto al ejecutable (verifica permisos de escritura): {e}"
                )
            })?;

            // 2. Reemplazo atómico nativo de Windows (NTFS permite renombrar un .exe en ejecución)
            if let Err(e) = std::fs::rename(&clean_current, &old_exe) {
                let _ = std::fs::remove_file(&staged_exe);
                return Err(format!("No se pudo preparar el reemplazo del ejecutable: {e}"));
            }

            if let Err(e) = std::fs::rename(&staged_exe, &clean_current) {
                let _ = std::fs::rename(&old_exe, &clean_current);
                let _ = std::fs::remove_file(&staged_exe);
                return Err(format!("No se pudo activar la nueva versión del ejecutable: {e}"));
            }

            let _ = std::fs::remove_file(&clean_inst);

            // 3. Relanzar directamente el nuevo ejecutable
            std::process::Command::new(&clean_current)
                .spawn()
                .map_err(|e| {
                    format!("Actualización instalada, pero falló el reinicio automático: {e}")
                })?;

            Ok(())
        }
        DirectUpdateKind::NsisSetup => {
            // Instalador oficial NSIS de Tauri en modo pasivo (/P) con actualización y reinicio (/R)
            std::process::Command::new(&clean_inst)
                .args(["/P", "/UPDATE", "/R"])
                .spawn()
                .map_err(|e| format!("No se pudo iniciar el instalador de actualización: {e}"))?;
            Ok(())
        }
        DirectUpdateKind::MsiPackage => {
            std::process::Command::new("msiexec.exe")
                .arg("/i")
                .arg(&clean_inst)
                .args(["/passive", "/norestart"])
                .spawn()
                .map_err(|e| format!("No se pudo iniciar Windows Installer para actualizar: {e}"))?;
            Ok(())
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn apply_windows_update(
    _installer_path: &std::path::Path,
    _kind: DirectUpdateKind,
) -> Result<(), String> {
    Err("La autoinstalación directa de paquetes sin firmar solo está disponible en Windows."
        .to_string())
}

async fn install_direct_github_update(
    app: &AppHandle,
    state: &UpdaterState,
) -> Result<(), String> {
    let mut pending_opt = { state.pending_direct.lock().await.clone() };
    if pending_opt.is_none() {
        let current_version = app.package_info().version.to_string();
        if let Ok(Some((_, fetched_pending))) = check_http_fallback(&current_version).await {
            pending_opt = fetched_pending;
        }
    }

    let pending = pending_opt
        .ok_or_else(|| "Tu versión de Orbyn Launcher ya está al día.".to_string())?;
    let target_version = pending.version.clone();

    let client = hardened_http_client(300)?;

    // 1. Obtener SHA-256 esperado desde checksums-sha256.txt si está adjunto en la release
    let mut expected_sha256: Option<String> = None;
    if let Some(ref sum_url) = pending.checksums_url {
        if let Ok(sum_resp) = follow_allowed_redirects(&client, sum_url).await {
            if sum_resp.status().is_success() {
                if let Ok(sum_bytes) = sum_resp.bytes().await {
                    if sum_bytes.len() <= MAX_CHECKSUMS_BYTES {
                        let text = String::from_utf8_lossy(&sum_bytes);
                        expected_sha256 = parse_sha256_for_asset(&text, &pending.asset_name);
                    }
                }
            }
        }
    }

    // 2. Descargar paquete en streaming con progreso en vivo y hash SHA-256 simultáneo
    let resp = follow_allowed_redirects(&client, &pending.download_url).await?;
    if !resp.status().is_success() {
        return Err(format!(
            "Error HTTP {} al descargar el paquete de actualización.",
            resp.status()
        ));
    }

    let total_bytes = resp.content_length();
    if let Some(len) = total_bytes {
        if len > MAX_UPDATER_BINARY_BYTES {
            return Err("El paquete de actualización supera el tamaño máximo permitido.".to_string());
        }
    }

    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("No se pudo resolver app_data_dir: {e}"))?;
    let updates_dir = app_data.join("updates");
    fs::create_dir_all(&updates_dir)
        .await
        .map_err(|e| format!("No se pudo crear la carpeta de actualizaciones: {e}"))?;

    let safe_name: String = pending
        .asset_name
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_'))
        .collect();
    let final_name = if safe_name.is_empty() {
        "orbyn-update.exe".to_string()
    } else {
        safe_name
    };
    let part_path = updates_dir.join(format!("{final_name}.part"));
    let final_path = updates_dir.join(&final_name);

    let mut file = File::create(&part_path)
        .await
        .map_err(|e| format!("No se pudo crear el archivo temporal de actualización: {e}"))?;

    let mut stream = resp.bytes_stream();
    let mut hasher = Sha256::new();
    let mut downloaded: u64 = 0;
    let mut last_reported: u64 = 0;

    let download_result: Result<(), String> = async {
        while let Some(chunk_res) = stream.next().await {
            let chunk = chunk_res
                .map_err(|e| format!("Error de red descargando actualización: {e}"))?;
            downloaded = downloaded.saturating_add(chunk.len() as u64);
            if downloaded > MAX_UPDATER_BINARY_BYTES {
                return Err("La descarga superó el límite de tamaño permitido.".to_string());
            }
            hasher.update(&chunk);
            file.write_all(&chunk)
                .await
                .map_err(|e| format!("Error escribiendo paquete de actualización: {e}"))?;

            let reached_end = total_bytes.map(|t| downloaded >= t).unwrap_or(false);
            if last_reported == 0 || reached_end || downloaded.saturating_sub(last_reported) >= 65_536
            {
                last_reported = downloaded;
                let percent = match total_bytes {
                    Some(t) if t > 0 => ((downloaded.saturating_mul(100)) / t).min(98) as u8,
                    _ => 0,
                };
                let _ = app.emit(
                    "updater-progress",
                    UpdaterProgressEvent {
                        stage: "downloading".to_string(),
                        downloaded_bytes: downloaded,
                        total_bytes,
                        percent,
                        version: Some(target_version.clone()),
                        error: None,
                    },
                );
            }
        }
        file.flush()
            .await
            .map_err(|e| format!("Error finalizando descarga en disco: {e}"))?;
        Ok(())
    }
    .await;

    drop(file);

    if let Err(err) = download_result {
        let _ = fs::remove_file(&part_path).await;
        return Err(err);
    }

    // 3. Verificar integridad SHA-256 antes de instalar
    if let Some(expected) = expected_sha256 {
        let _ = app.emit(
            "updater-progress",
            UpdaterProgressEvent {
                stage: "verifying".to_string(),
                downloaded_bytes: downloaded,
                total_bytes: Some(downloaded),
                percent: 98,
                version: Some(target_version.clone()),
                error: None,
            },
        );
        let actual = hex::encode(hasher.finalize());
        if !actual.eq_ignore_ascii_case(&expected) {
            let _ = fs::remove_file(&part_path).await;
            return Err(
                "La verificación de integridad SHA-256 del paquete de actualización falló."
                    .to_string(),
            );
        }
    }

    let _ = fs::remove_file(&final_path).await;
    fs::rename(&part_path, &final_path)
        .await
        .map_err(|e| format!("No se pudo preparar el archivo de actualización: {e}"))?;

    let _ = app.emit(
        "updater-progress",
        UpdaterProgressEvent {
            stage: "installing".to_string(),
            downloaded_bytes: downloaded,
            total_bytes: Some(downloaded),
            percent: 99,
            version: Some(target_version.clone()),
            error: None,
        },
    );

    let update_path = final_path.clone();
    let update_kind = pending.kind;
    tokio::task::spawn_blocking(move || apply_windows_update(&update_path, update_kind))
        .await
        .map_err(|e| format!("Error interno al aplicar actualización: {e}"))??;

    let _ = app.emit(
        "updater-progress",
        UpdaterProgressEvent {
            stage: "restarting".to_string(),
            downloaded_bytes: downloaded,
            total_bytes: Some(downloaded),
            percent: 100,
            version: Some(target_version),
            error: None,
        },
    );

    tokio::time::sleep(Duration::from_millis(120)).await;
    app.exit(0);
    Ok(())
}

/// Comprueba automáticamente si existe una nueva versión de Orbyn Launcher.
/// Consulta primero `Karsl-co/orbyn-releases` (respuesta <0.5s, SHA-256 verificado, sin abrir GitHub)
/// y mantiene respaldo con el actualizador firmado Tauri v2.
#[tauri::command]
pub async fn check_launcher_update(
    app: AppHandle,
    state: State<'_, UpdaterState>,
    manual: Option<bool>,
) -> Result<LauncherUpdateInfo, String> {
    let current_version = app.package_info().version.to_string();
    if option_env!("ORBYN_ENABLE_UPDATER") != Some("1") {
        return Ok(LauncherUpdateInfo {
            available: false, current_version, version: None, notes: None, date: None,
            can_auto_install: false, release_url: None, error: None,
        });
    }
    let is_manual = manual.unwrap_or(false);

    // Signed latest.json is authoritative for releases generated by tauri-action.
    if let Ok(updater) = build_orbyn_updater(&app, 12) {
        if let Ok(update) = updater.check().await {
            *state.pending_direct.lock().await = None;
            return Ok(match update {
                Some(update) => LauncherUpdateInfo {
                    available: true, current_version, version: Some(update.version),
                    notes: update.body, date: update.date.map(|d| d.to_string()),
                    can_auto_install: true, release_url: Some(GITHUB_RELEASES_LATEST_PAGE.to_string()),
                    error: None,
                },
                None => LauncherUpdateInfo {
                    available: false, current_version, version: None, notes: None, date: None,
                    can_auto_install: true, release_url: None, error: None,
                },
            });
        }
    }
    // Legacy discovery may still advertise releases, but cannot bypass signing.
    let fallback_res = check_http_fallback(&current_version).await;
    match fallback_res {
        Ok(Some((mut info, _pending))) => {
            *state.pending_direct.lock().await = None;
            info.can_auto_install = false;
            return Ok(info);
        }
        Ok(None) => {
            *state.pending_direct.lock().await = None;
            return Ok(LauncherUpdateInfo {
                available: false,
                current_version,
                version: None,
                notes: None,
                date: None,
                can_auto_install: true,
                release_url: None,
                error: None,
            });
        }
        Err(err) => {
            // 2. Respaldo secundario: actualizador nativo Tauri v2 firmado
            if let Ok(updater) = build_orbyn_updater(&app, 6) {
                if let Ok(Some(update)) = updater.check().await {
                    *state.pending_direct.lock().await = None;
                    return Ok(LauncherUpdateInfo {
                        available: true,
                        current_version,
                        version: Some(update.version),
                        notes: update.body,
                        date: update.date.map(|d| d.to_string()),
                        can_auto_install: true,
                        release_url: Some(FALLBACK_DOWNLOAD_URL.to_string()),
                        error: None,
                    });
                }
            }

            Ok(LauncherUpdateInfo {
                available: false,
                current_version,
                version: None,
                notes: None,
                date: None,
                can_auto_install: false,
                release_url: None,
                error: if is_manual {
                    Some(friendly_updater_error(&err))
                } else {
                    None
                },
            })
        }
    }
}

/// Descarga, verifica e instala la actualización disponible directamente dentro del launcher
/// emitiendo eventos `updater-progress` en tiempo real y reiniciando Orbyn automáticamente.
#[tauri::command]
pub async fn download_and_install_update(
    app: AppHandle,
    state: State<'_, UpdaterState>,
) -> Result<(), String> {
    if state
        .downloading
        .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
        .is_err()
    {
        return Err("Ya hay una actualización descargándose en este momento.".to_string());
    }
    let guard = DownloadLockGuard(&state.downloading);

    let _ = app.emit(
        "updater-progress",
        UpdaterProgressEvent {
            stage: "checking".to_string(),
            downloaded_bytes: 0,
            total_bytes: None,
            percent: 0,
            version: None,
            error: None,
        },
    );

    // 1. Si ya hay paquete directo verificado SHA-256 (Windows), instalar inmediatamente sin esperar timeouts
    let has_direct_pending = state.pending_direct.lock().await.is_some();
    if has_direct_pending || cfg!(target_os = "windows") {
        let direct_res = install_direct_github_update(&app, &state).await;
        if direct_res.is_ok() {
            drop(guard);
            return Ok(());
        }
        if has_direct_pending {
            if let Err(ref err) = direct_res {
                let msg = friendly_updater_error(err);
                let _ = app.emit(
                    "updater-progress",
                    UpdaterProgressEvent {
                        stage: "error".to_string(),
                        downloaded_bytes: 0,
                        total_bytes: None,
                        percent: 0,
                        version: None,
                        error: Some(msg.clone()),
                    },
                );
                drop(guard);
                return Err(msg);
            }
        }
    }

    // 2. Respaldo: actualizador nativo Tauri v2 si hay manifiesto firmado disponible
    if let Ok(updater) = build_orbyn_updater(&app, 120) {
        if let Ok(Some(update)) = updater.check().await {
            let target_version = update.version.clone();
            let downloaded_acc = Arc::new(AtomicU64::new(0));
            let last_reported_bytes = Arc::new(AtomicU64::new(0));

            let app_chunk = app.clone();
            let version_chunk = target_version.clone();
            let acc_chunk = downloaded_acc.clone();
            let last_chunk = last_reported_bytes.clone();

            let app_finish = app.clone();
            let version_finish = target_version.clone();
            let acc_finish = downloaded_acc.clone();

            let install_res = update
                .download_and_install(
                    move |chunk_length, content_length| {
                        let total_downloaded =
                            acc_chunk.fetch_add(chunk_length as u64, Ordering::Relaxed)
                                + chunk_length as u64;
                        let prev = last_chunk.load(Ordering::Relaxed);
                        let reached_end = content_length
                            .map(|total| total_downloaded >= total)
                            .unwrap_or(false);

                        if prev == 0
                            || reached_end
                            || total_downloaded.saturating_sub(prev) >= 65_536
                        {
                            last_chunk.store(total_downloaded, Ordering::Relaxed);
                            let percent = match content_length {
                                Some(total) if total > 0 => {
                                    ((total_downloaded.saturating_mul(100)) / total).min(99) as u8
                                }
                                _ => 0,
                            };
                            let _ = app_chunk.emit(
                                "updater-progress",
                                UpdaterProgressEvent {
                                    stage: "downloading".to_string(),
                                    downloaded_bytes: total_downloaded,
                                    total_bytes: content_length,
                                    percent,
                                    version: Some(version_chunk.clone()),
                                    error: None,
                                },
                            );
                        }
                    },
                    move || {
                        let downloaded = acc_finish.load(Ordering::Relaxed);
                        let _ = app_finish.emit(
                            "updater-progress",
                            UpdaterProgressEvent {
                                stage: "installing".to_string(),
                                downloaded_bytes: downloaded,
                                total_bytes: Some(downloaded),
                                percent: 99,
                                version: Some(version_finish),
                                error: None,
                            },
                        );
                    },
                )
                .await;

            if install_res.is_ok() {
                let final_bytes = downloaded_acc.load(Ordering::Relaxed);
                let _ = app.emit(
                    "updater-progress",
                    UpdaterProgressEvent {
                        stage: "restarting".to_string(),
                        downloaded_bytes: final_bytes,
                        total_bytes: Some(final_bytes),
                        percent: 100,
                        version: Some(target_version),
                        error: None,
                    },
                );
                tokio::time::sleep(Duration::from_millis(300)).await;
                drop(guard);
                app.restart();
            }
        }
    }

    let msg = friendly_updater_error("No hay una actualización auto-instalable disponible.");
    let _ = app.emit(
        "updater-progress",
        UpdaterProgressEvent {
            stage: "error".to_string(),
            downloaded_bytes: 0,
            total_bytes: None,
            percent: 0,
            version: None,
            error: Some(msg.clone()),
        },
    );
    drop(guard);
    Err(msg)
}

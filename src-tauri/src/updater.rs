use crate::{content::ContentState, launcher::LauncherState};
use serde::Serialize;
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::sync::Mutex;

#[derive(Default)]
pub struct UpdaterState(Mutex<()>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LauncherUpdateInfo {
    available: bool,
    current_version: String,
    version: Option<String>,
    notes: Option<String>,
    date: Option<String>,
    can_auto_install: bool,
    release_url: Option<String>,
    error: Option<String>,
}

fn official_asset(url: &str, version: &str) -> bool {
    let base = format!("https://github.com/Posho07208/viscosquad/releases/download/v{version}/ViscoSquad_{version}_x64");
    url == format!("{base}-setup.exe") || url == format!("{base}_en-US.msi")
}

async fn latest(app: &AppHandle) -> Result<Option<Update>, String> {
    let updater = app
        .updater_builder()
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| e.to_string())?;
    let update = updater
        .check()
        .await
        .map_err(|e| format!("No se pudo consultar GitHub: {e}"))?;
    if let Some(u) = &update {
        if !official_asset(u.download_url.as_str(), &u.version) || u.signature.trim().is_empty() {
            return Err("El instalador no pertenece al canal firmado de ViscoSquad.".into());
        }
    }
    Ok(update)
}

#[tauri::command]
pub async fn check_launcher_update(app: AppHandle) -> Result<LauncherUpdateInfo, String> {
    let update = latest(&app).await?;
    Ok(LauncherUpdateInfo {
        current_version: app.package_info().version.to_string(),
        available: update.is_some(),
        version: update.as_ref().map(|u| u.version.clone()),
        notes: update.as_ref().and_then(|u| u.body.clone()),
        date: update.as_ref().and_then(|u| u.date.map(|d| d.to_string())),
        can_auto_install: true,
        release_url: None,
        error: None,
    })
}

fn progress(
    app: &AppHandle,
    stage: &str,
    version: &str,
    bytes: u64,
    total: Option<u64>,
    percent: u64,
) {
    let _ = app.emit(
        "updater-progress",
        serde_json::json!({
            "stage":stage, "version":version, "downloadedBytes":bytes,
            "totalBytes":total,"percent":percent,"error":null
        }),
    );
}

#[tauri::command]
pub async fn download_and_install_update(
    app: AppHandle,
    state: State<'_, UpdaterState>,
    version: String,
) -> Result<(), String> {
    let _guard = state
        .0
        .try_lock()
        .map_err(|_| "Ya hay una actualización en curso.")?;
    let mut update = latest(&app)
        .await?
        .filter(|u| u.version == version)
        .ok_or("La versión disponible cambió. Busca actualizaciones de nuevo.")?;
    update.timeout = Some(Duration::from_secs(300));
    let mut downloaded = 0u64;
    let mut reported = 0u64;
    let bytes = update
        .download(
            |chunk, total| {
                downloaded += chunk as u64;
                if reported == 0 || downloaded - reported >= 131072 {
                    reported = downloaded;
                    let pct = total
                        .filter(|n| *n > 0)
                        .map_or(0, |n| (downloaded * 100 / n).min(99));
                    progress(&app, "downloading", &version, downloaded, total, pct);
                }
            },
            || {},
        )
        .await
        .map_err(|e| format!("Error de descarga o firma: {e}"))?;

    // Keep both locks until Windows takes over so no new game can start mid-install.
    let content = app.state::<ContentState>();
    let launcher = app.state::<LauncherState>();
    let active = content.active_installs.lock().await;
    let running = launcher.running.lock().await;
    if !active.is_empty() || !running.is_empty() {
        return Err("Cierra Minecraft y espera a que terminen las instalaciones.".into());
    }
    progress(
        &app,
        "installing",
        &version,
        downloaded,
        Some(downloaded),
        100,
    );
    update
        .install(bytes)
        .map_err(|e| format!("Error de instalación: {e}"))?;
    app.restart()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_exact_release_assets() {
        let url = "https://github.com/Posho07208/viscosquad/releases/download/v1.0.2/ViscoSquad_1.0.2_x64-setup.exe";
        assert!(official_asset(url, "1.0.2"));
        assert!(official_asset(
            &url.replace("-setup.exe", "_en-US.msi"),
            "1.0.2"
        ));
        assert!(!official_asset(url, "1.0.3"));
        assert!(!official_asset(
            &url.replace("Posho07208", "other"),
            "1.0.2"
        ));
        assert!(!official_asset(&url.replace("https:", "http:"), "1.0.2"));
    }
}

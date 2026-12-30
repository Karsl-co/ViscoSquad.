use std::fs as std_fs;
use std::io::Cursor;
use std::path::PathBuf;
use std::time::UNIX_EPOCH;

use base64::{engine::general_purpose, Engine as _};
use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use serde::Serialize;
use tauri::AppHandle;
use tauri_plugin_opener::OpenerExt;
use tokio::fs;

use crate::instances;
use crate::security::safe_relative_path;

const MAX_SCREENSHOT_BYTES: u64 = 32 * 1024 * 1024; // 32 MB

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScreenshotItem {
    pub id: String,
    pub instance_id: String,
    pub instance_name: String,
    pub file_name: String,
    pub modified_at: i64,
    pub size_bytes: u64,
    pub width: u32,
    pub height: u32,
    pub thumb_data_url: String,
}

fn is_supported_image_ext(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.ends_with(".png")
        || lower.ends_with(".jpg")
        || lower.ends_with(".jpeg")
        || lower.ends_with(".webp")
}

fn mime_for_filename(name: &str) -> &'static str {
    let lower = name.to_ascii_lowercase();
    if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else {
        "image/png"
    }
}

fn validate_single_filename(file_name: &str) -> Result<String, String> {
    if file_name.is_empty()
        || file_name.contains('/')
        || file_name.contains('\\')
        || !is_supported_image_ext(file_name)
    {
        return Err("Nombre de captura inválido.".to_string());
    }
    safe_relative_path(file_name)?;
    Ok(file_name.to_string())
}

fn resolve_screenshot_path(
    app: &AppHandle,
    instance_id: &str,
    file_name: &str,
) -> Result<PathBuf, String> {
    let clean_name = validate_single_filename(file_name)?;
    let dir = instances::instance_dir(app, instance_id)?;
    Ok(dir.join("screenshots").join(clean_name))
}

fn make_thumbnail_jpeg(raw_bytes: &[u8]) -> Result<(u32, u32, String), String> {
    let img = image::load_from_memory(raw_bytes)
        .map_err(|e| format!("No se pudo decodificar la captura: {e}"))?;
    let width = img.width();
    let height = img.height();

    let resized = if width > 640 || height > 360 {
        img.resize(640, 360, FilterType::Triangle)
    } else {
        img
    };

    let rgb = resized.to_rgb8();
    let mut out = Cursor::new(Vec::new());
    let mut encoder = JpegEncoder::new_with_quality(&mut out, 82);
    encoder
        .encode(
            rgb.as_raw(),
            rgb.width(),
            rgb.height(),
            image::ExtendedColorType::Rgb8,
        )
        .map_err(|e| format!("Error codificando miniatura: {e}"))?;

    let b64 = general_purpose::STANDARD.encode(out.into_inner());
    Ok((width, height, format!("data:image/jpeg;base64,{b64}")))
}

#[tauri::command]
pub async fn list_screenshots(app: AppHandle) -> Result<Vec<ScreenshotItem>, String> {
    let root = instances::instances_root(&app)?;
    tokio::task::spawn_blocking(move || {
        if !root.is_dir() {
            return Ok(Vec::new());
        }

        let mut items: Vec<ScreenshotItem> = Vec::new();
        let Ok(inst_entries) = std_fs::read_dir(&root) else {
            return Ok(Vec::new());
        };

        for entry in inst_entries.flatten() {
            let inst_dir = entry.path();
            if !inst_dir.is_dir() {
                continue;
            }
            let inst_id = entry.file_name().to_string_lossy().to_string();
            if instances::validate_instance_id(&inst_id).is_err() {
                continue;
            }

            let manifest_path = inst_dir.join("instance.json");
            let instance_name = std_fs::read_to_string(&manifest_path)
                .ok()
                .and_then(|raw| serde_json::from_str::<serde_json::Value>(&raw).ok())
                .and_then(|v| v["name"].as_str().map(|s| s.to_string()))
                .unwrap_or_else(|| "Instancia".to_string());

            let shots_dir = inst_dir.join("screenshots");
            if !shots_dir.is_dir() {
                continue;
            }

            let Ok(shot_entries) = std_fs::read_dir(&shots_dir) else {
                continue;
            };

            for shot in shot_entries.flatten() {
                let path = shot.path();
                if !path.is_file() {
                    continue;
                }
                let file_name = shot.file_name().to_string_lossy().to_string();
                if validate_single_filename(&file_name).is_err() {
                    continue;
                }
                let Ok(meta) = shot.metadata() else {
                    continue;
                };
                if meta.len() == 0 || meta.len() > MAX_SCREENSHOT_BYTES {
                    continue;
                }

                let modified_at = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as i64)
                    .unwrap_or(0);

                let Ok(bytes) = std_fs::read(&path) else {
                    continue;
                };
                let Ok((width, height, thumb_data_url)) = make_thumbnail_jpeg(&bytes) else {
                    continue;
                };

                items.push(ScreenshotItem {
                    id: format!("{inst_id}::{file_name}"),
                    instance_id: inst_id.clone(),
                    instance_name: instance_name.clone(),
                    file_name,
                    modified_at,
                    size_bytes: meta.len(),
                    width,
                    height,
                    thumb_data_url,
                });
            }
        }

        items.sort_by(|a, b| b.modified_at.cmp(&a.modified_at));
        Ok(items)
    })
    .await
    .map_err(|e| format!("Error cargando capturas de pantalla: {e}"))?
}

#[tauri::command]
pub async fn get_screenshot_full(
    app: AppHandle,
    instance_id: String,
    file_name: String,
) -> Result<String, String> {
    let path = resolve_screenshot_path(&app, &instance_id, &file_name)?;
    let meta = fs::metadata(&path)
        .await
        .map_err(|_| "La captura ya no existe en disco.".to_string())?;
    if !meta.is_file() || meta.len() > MAX_SCREENSHOT_BYTES {
        return Err("La captura supera el límite permitido (32 MB).".to_string());
    }
    let bytes = fs::read(&path)
        .await
        .map_err(|e| format!("No se pudo leer la captura: {e}"))?;
    let mime = mime_for_filename(&file_name);
    Ok(format!(
        "data:{mime};base64,{}",
        general_purpose::STANDARD.encode(&bytes)
    ))
}

#[tauri::command]
pub async fn delete_screenshot(
    app: AppHandle,
    instance_id: String,
    file_name: String,
) -> Result<bool, String> {
    let path = resolve_screenshot_path(&app, &instance_id, &file_name)?;
    let is_file = fs::metadata(&path)
        .await
        .map(|m| m.is_file())
        .unwrap_or(false);
    if !is_file {
        return Ok(false);
    }
    fs::remove_file(&path)
        .await
        .map_err(|e| format!("No se pudo eliminar la captura: {e}"))?;
    Ok(true)
}

#[tauri::command]
pub async fn open_screenshot_folder(app: AppHandle, instance_id: String) -> Result<(), String> {
    let inst_dir = instances::instance_dir(&app, &instance_id)?;
    if !fs::try_exists(inst_dir.join("instance.json"))
        .await
        .unwrap_or(false)
    {
        return Err("La instancia no existe en disco.".to_string());
    }
    let dir = inst_dir.join("screenshots");
    fs::create_dir_all(&dir)
        .await
        .map_err(|e| format!("No se pudo preparar la carpeta de capturas: {e}"))?;
    app.opener()
        .open_path(dir.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| format!("No se pudo abrir la carpeta de capturas: {e}"))
}

#[tauri::command]
pub async fn open_screenshot_file(
    app: AppHandle,
    instance_id: String,
    file_name: String,
) -> Result<(), String> {
    let path = resolve_screenshot_path(&app, &instance_id, &file_name)?;
    let is_file = fs::metadata(&path)
        .await
        .map(|m| m.is_file())
        .unwrap_or(false);
    if !is_file {
        return Err("La captura no existe en disco.".to_string());
    }
    app.opener()
        .open_path(path.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| format!("No se pudo abrir la captura: {e}"))
}

#[tauri::command]
pub async fn export_screenshot(
    app: AppHandle,
    instance_id: String,
    file_name: String,
    dest_path: String,
) -> Result<(), String> {
    let src = resolve_screenshot_path(&app, &instance_id, &file_name)?;
    let is_file = fs::metadata(&src)
        .await
        .map(|m| m.is_file())
        .unwrap_or(false);
    if !is_file {
        return Err("La captura no existe en disco.".to_string());
    }
    let trimmed = dest_path.trim();
    if trimmed.is_empty() || trimmed.contains('\0') || !is_supported_image_ext(trimmed) {
        return Err("La ruta de destino debe terminar en .png, .jpg, .jpeg o .webp.".to_string());
    }
    fs::copy(&src, PathBuf::from(trimmed))
        .await
        .map_err(|e| format!("No se pudo guardar la captura: {e}"))?;
    Ok(())
}

use std::collections::HashSet;
use std::path::{Path, PathBuf};

use serde::Serialize;
use sysinfo::Disks;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_opener::OpenerExt;
use tokio::fs;

use crate::content::ContentState;
use crate::instances::{self, InstanceState};
use crate::launcher::LauncherState;
use crate::models::Instance;

const MAX_WALK_DEPTH: usize = 32;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageItem {
    pub id: String,
    pub kind: String, // "instance" | "shared"
    pub name: String,
    pub subtitle: Option<String>,
    pub path: String,
    pub size_bytes: u64,
    pub file_count: u64,
    pub removable: bool,
    pub running: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StorageOverview {
    pub data_dir: String,
    pub disk_total_bytes: u64,
    pub disk_free_bytes: u64,
    pub instances_bytes: u64,
    pub shared_bytes: u64,
    pub total_orbyn_bytes: u64,
    pub items: Vec<StorageItem>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteStorageResult {
    pub removed_count: usize,
    pub freed_bytes: u64,
    pub skipped: Vec<String>,
}

fn dir_size_and_count(root: &Path) -> (u64, u64) {
    if !root.exists() {
        return (0, 0);
    }
    let mut total_bytes = 0u64;
    let mut file_count = 0u64;
    let mut stack: Vec<(PathBuf, usize)> = vec![(root.to_path_buf(), 0)];

    while let Some((dir, depth)) = stack.pop() {
        if depth > MAX_WALK_DEPTH {
            continue;
        }
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry_res in entries {
            let Ok(entry) = entry_res else {
                continue;
            };
            let path = entry.path();
            let Ok(meta) = std::fs::symlink_metadata(&path) else {
                continue;
            };
            if meta.file_type().is_symlink() {
                continue;
            }
            if meta.is_file() {
                total_bytes = total_bytes.saturating_add(meta.len());
                file_count = file_count.saturating_add(1);
            } else if meta.is_dir() {
                stack.push((path, depth + 1));
            }
        }
    }

    (total_bytes, file_count)
}

fn find_disk_space(target: &Path) -> (u64, u64) {
    let disks = Disks::new_with_refreshed_list();
    let target_canon = std::fs::canonicalize(target).unwrap_or_else(|_| target.to_path_buf());
    let target_str = target_canon.to_string_lossy().to_string();
    let target_norm = target_str
        .strip_prefix(r"\\?\")
        .unwrap_or(&target_str)
        .to_ascii_lowercase();

    let mut best_match: Option<(usize, u64, u64)> = None;
    for disk in disks.list() {
        let mp = disk.mount_point();
        let mp_str = mp.to_string_lossy().to_string();
        let matches = if cfg!(target_os = "windows") {
            let mp_norm = mp_str.to_ascii_lowercase();
            !mp_norm.is_empty() && target_norm.starts_with(&mp_norm)
        } else {
            target_canon.starts_with(mp)
        };
        if matches {
            let score = mp_str.len();
            let replace = match best_match {
                None => true,
                Some((prev_score, _, _)) => score > prev_score,
            };
            if replace {
                best_match = Some((score, disk.total_space(), disk.available_space()));
            }
        }
    }

    if let Some((_, total, free)) = best_match {
        return (total, free);
    }

    disks
        .list()
        .first()
        .map(|d| (d.total_space(), d.available_space()))
        .unwrap_or((0, 0))
}

fn shared_bucket_defs(data_dir: &Path) -> Vec<(&'static str, &'static str, &'static str, PathBuf)> {
    vec![
        (
            "shared:versions",
            "Versiones de Minecraft",
            "Archivos client.jar y perfiles de versión",
            data_dir.join("minecraft_core").join("versions"),
        ),
        (
            "shared:libraries",
            "Librerías compartidas",
            "Dependencias Maven compartidas entre instancias",
            data_dir.join("minecraft_core").join("libraries"),
        ),
        (
            "shared:assets",
            "Assets y recursos",
            "Texturas, sonidos e idiomas base de Minecraft",
            data_dir.join("minecraft_core").join("assets"),
        ),
        (
            "shared:runtimes",
            "Runtimes de Java",
            "Instalaciones Eclipse Temurin gestionadas por Orbyn",
            data_dir.join("runtimes"),
        ),
        (
            "shared:skins",
            "Galería de skins",
            "Skins PNG importadas y asignaciones locales",
            data_dir.join("skins"),
        ),
    ]
}

fn resolve_allowed_storage_path(app: &AppHandle, item_id: Option<&str>) -> Result<PathBuf, String> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("No se pudo resolver app_data_dir: {e}"))?;

    let Some(raw_id) = item_id.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(data_dir);
    };

    if let Some(inst_id) = raw_id.strip_prefix("instance:") {
        let valid_id = instances::validate_instance_id(inst_id)?;
        return Ok(data_dir.join("instances").join(valid_id));
    }

    for (id, _, _, path) in shared_bucket_defs(&data_dir) {
        if id == raw_id {
            return Ok(path);
        }
    }

    Err("Elemento de almacenamiento no reconocido.".to_string())
}

#[tauri::command]
pub async fn get_storage_overview(
    app: AppHandle,
    launcher_state: State<'_, LauncherState>,
) -> Result<StorageOverview, String> {
    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("No se pudo resolver app_data_dir: {e}"))?;
    fs::create_dir_all(&data_dir)
        .await
        .map_err(|e| format!("No se pudo acceder a la carpeta de datos: {e}"))?;

    let running_ids: HashSet<String> = {
        let map = launcher_state.running.lock().await;
        map.keys().cloned().collect()
    };

    let overview = tokio::task::spawn_blocking(move || {
        let (disk_total_bytes, disk_free_bytes) = find_disk_space(&data_dir);
        let mut items: Vec<StorageItem> = Vec::new();
        let mut shared_bytes = 0u64;
        let mut instances_bytes = 0u64;

        for (id, name, subtitle, path) in shared_bucket_defs(&data_dir) {
            let (size_bytes, file_count) = dir_size_and_count(&path);
            shared_bytes = shared_bytes.saturating_add(size_bytes);
            items.push(StorageItem {
                id: id.to_string(),
                kind: "shared".to_string(),
                name: name.to_string(),
                subtitle: Some(subtitle.to_string()),
                path: path.to_string_lossy().to_string(),
                size_bytes,
                file_count,
                removable: size_bytes > 0 && running_ids.is_empty(),
                running: !running_ids.is_empty() && id != "shared:skins",
            });
        }

        let instances_root = data_dir.join("instances");
        if let Ok(entries) = std::fs::read_dir(&instances_root) {
            for entry_res in entries {
                let Ok(entry) = entry_res else {
                    continue;
                };
                let path = entry.path();
                if !path.is_dir() {
                    continue;
                }
                let dir_name = entry.file_name().to_string_lossy().to_string();
                if instances::validate_instance_id(&dir_name).is_err() {
                    continue;
                }
                let manifest_path = path.join("instance.json");
                let Ok(raw) = std::fs::read_to_string(&manifest_path) else {
                    continue;
                };
                let Ok(inst) = serde_json::from_str::<Instance>(&raw) else {
                    continue;
                };
                if inst.id != dir_name {
                    continue;
                }

                let (size_bytes, file_count) = dir_size_and_count(&path);
                let is_running = running_ids.contains(&inst.id);
                instances_bytes = instances_bytes.saturating_add(size_bytes);
                items.push(StorageItem {
                    id: format!("instance:{}", inst.id),
                    kind: "instance".to_string(),
                    name: inst.name,
                    subtitle: Some(format!("Instancia · {} {}", inst.loader.as_str(), inst.version)),
                    path: path.to_string_lossy().to_string(),
                    size_bytes,
                    file_count,
                    removable: !is_running,
                    running: is_running,
                });
            }
        }

        items.sort_by(|a, b| {
            b.size_bytes
                .cmp(&a.size_bytes)
                .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
        });

        StorageOverview {
            data_dir: data_dir.to_string_lossy().to_string(),
            disk_total_bytes,
            disk_free_bytes,
            instances_bytes,
            shared_bytes,
            total_orbyn_bytes: instances_bytes.saturating_add(shared_bytes),
            items,
        }
    })
    .await
    .map_err(|e| format!("Error analizando espacio en disco: {e}"))?;

    Ok(overview)
}

#[tauri::command]
pub async fn open_storage_folder(
    app: AppHandle,
    item_id: Option<String>,
) -> Result<(), String> {
    let target = resolve_allowed_storage_path(&app, item_id.as_deref())?;
    fs::create_dir_all(&target)
        .await
        .map_err(|e| format!("No se pudo preparar la carpeta: {e}"))?;
    let path_str = target.to_string_lossy().to_string();
    app.opener()
        .open_path(path_str, None::<&str>)
        .map_err(|e| format!("No se pudo abrir la carpeta en el explorador: {e}"))
}

#[tauri::command]
pub async fn delete_storage_items(
    app: AppHandle,
    instance_state: State<'_, InstanceState>,
    launcher_state: State<'_, LauncherState>,
    content_state: State<'_, ContentState>,
    item_ids: Vec<String>,
) -> Result<DeleteStorageResult, String> {
    if item_ids.is_empty() {
        return Ok(DeleteStorageResult {
            removed_count: 0,
            freed_bytes: 0,
            skipped: Vec::new(),
        });
    }

    let running_ids: HashSet<String> = {
        let map = launcher_state.running.lock().await;
        map.keys().cloned().collect()
    };
    let active_installs: HashSet<String> = {
        let set = content_state.active_installs.lock().await;
        set.clone()
    };

    let data_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("No se pudo resolver app_data_dir: {e}"))?;

    let mut removed_count = 0usize;
    let mut freed_bytes = 0u64;
    let mut skipped: Vec<String> = Vec::new();
    let mut touched_instances = false;
    let mut cleared_versions_or_libs = false;

    for raw_id in item_ids {
        let id = raw_id.trim();
        if let Some(inst_id) = id.strip_prefix("instance:") {
            let Ok(valid_id) = instances::validate_instance_id(inst_id) else {
                skipped.push(format!("ID inválido: {id}"));
                continue;
            };
            if running_ids.contains(&valid_id) {
                skipped.push("Instancia en ejecución: ciérrala antes de eliminarla.".to_string());
                continue;
            }
            if active_installs.contains(&valid_id) {
                skipped.push("Instancia instalándose: espera a que termine.".to_string());
                continue;
            }

            let _guard = instance_state.lock.lock().await;
            let dir = data_dir.join("instances").join(&valid_id);
            if !fs::try_exists(&dir).await.unwrap_or(false) {
                continue;
            }
            let dir_for_size = dir.clone();
            let (sz, _) = tokio::task::spawn_blocking(move || dir_size_and_count(&dir_for_size))
                .await
                .unwrap_or((0, 0));

            match fs::remove_dir_all(&dir).await {
                Ok(()) => {
                    removed_count += 1;
                    freed_bytes = freed_bytes.saturating_add(sz);
                    touched_instances = true;
                }
                Err(e) => {
                    skipped.push(format!("No se pudo eliminar instancia: {e}"));
                }
            }
            continue;
        }

        let matched_shared = shared_bucket_defs(&data_dir)
            .into_iter()
            .find(|(bucket_id, _, _, _)| *bucket_id == id);

        let Some((bucket_id, label, _, path)) = matched_shared else {
            skipped.push(format!("Elemento desconocido: {id}"));
            continue;
        };

        if bucket_id != "shared:skins" && (!running_ids.is_empty() || !active_installs.is_empty()) {
            skipped.push(format!(
                "{label}: cierra Minecraft y espera a que terminen las descargas antes de limpiar."
            ));
            continue;
        }

        if !fs::try_exists(&path).await.unwrap_or(false) {
            continue;
        }

        let path_for_size = path.clone();
        let (sz, _) = tokio::task::spawn_blocking(move || dir_size_and_count(&path_for_size))
            .await
            .unwrap_or((0, 0));

        match fs::remove_dir_all(&path).await {
            Ok(()) => {
                let _ = fs::create_dir_all(&path).await;
                removed_count += 1;
                freed_bytes = freed_bytes.saturating_add(sz);
                if matches!(
                    bucket_id,
                    "shared:versions" | "shared:libraries" | "shared:assets"
                ) {
                    cleared_versions_or_libs = true;
                }
            }
            Err(e) => {
                skipped.push(format!("No se pudo limpiar {label}: {e}"));
            }
        }
    }

    // Si se limpiaron versiones/librerías/assets compartidos, marcar las instancias como pendientes de reinstalación
    if cleared_versions_or_libs {
        let instances_root = data_dir.join("instances");
        if let Ok(mut entries) = fs::read_dir(&instances_root).await {
            while let Ok(Some(entry)) = entries.next_entry().await {
                let dir_name = entry.file_name().to_string_lossy().to_string();
                if instances::validate_instance_id(&dir_name).is_err() {
                    continue;
                }
                let _ = instances::mark_instance_installed(&app, &dir_name, false).await;
                touched_instances = true;
            }
        }
    }

    if touched_instances {
        let _ = app.emit("instances-changed", ());
    }

    Ok(DeleteStorageResult {
        removed_count,
        freed_bytes,
        skipped,
    })
}

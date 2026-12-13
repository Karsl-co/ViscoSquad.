use std::fs;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

const LEGACY_APP_IDENTIFIER: &str = "com.orbitlauncher.app";
const MIGRATION_SENTINEL: &str = ".migrated_from_orbit";

/// Migra automáticamente datos locales desde la carpeta anterior de Orbit Launcher
/// (`com.orbitlauncher.app`) hacia la nueva carpeta de Orbyn Launcher (`lat.orblrch.launcher`)
/// sin sobrescribir archivos existentes ni perder instancias, cuentas, skins o runtimes.
pub fn migrate_legacy_orbit_data(app: &AppHandle) {
    let Ok(new_dir) = app.path().app_data_dir() else {
        return;
    };
    let Some(parent) = new_dir.parent() else {
        return;
    };

    let legacy_dir = parent.join(LEGACY_APP_IDENTIFIER);
    if legacy_dir == new_dir || !legacy_dir.is_dir() {
        return;
    }

    let sentinel = new_dir.join(MIGRATION_SENTINEL);
    if sentinel.exists() {
        return;
    }

    // Caso óptimo: la carpeta nueva aún no existe o está vacía → renombrado atómico O(1)
    let new_dir_empty = !new_dir.exists()
        || fs::read_dir(&new_dir)
            .map(|mut it| it.next().is_none())
            .unwrap_or(false);

    let mut had_error = false;

    if new_dir_empty {
        if new_dir.exists() {
            let _ = fs::remove_dir(&new_dir);
        }
        if fs::rename(&legacy_dir, &new_dir).is_ok() {
            rewrite_migrated_java_paths(&legacy_dir, &new_dir);
            let _ = fs::write(&sentinel, b"migrated-rename\n");
            return;
        }
    }

    // Fallback seguro: fusionar entrada por entrada sin sobrescribir datos más recientes
    if fs::create_dir_all(&new_dir).is_err() {
        return;
    }

    let Ok(entries) = fs::read_dir(&legacy_dir) else {
        return;
    };

    for entry in entries.flatten() {
        let file_name = entry.file_name();
        let name_str = file_name.to_string_lossy();
        if name_str == MIGRATION_SENTINEL
            || name_str.eq_ignore_ascii_case("EBWebView")
            || name_str.eq_ignore_ascii_case("WebView")
        {
            continue;
        }

        let src_path = entry.path();
        let dst_path = new_dir.join(&file_name);

        if dst_path.exists() {
            if src_path.is_dir() && dst_path.is_dir() {
                if merge_directory_safe(&src_path, &dst_path).is_err() {
                    had_error = true;
                }
            }
            continue;
        }

        // Intentar mover primero (rápido); si falla (otro volumen/bloqueo), copiar sin borrar origen
        if fs::rename(&src_path, &dst_path).is_err() {
            let copy_res = if src_path.is_dir() {
                copy_dir_recursive(&src_path, &dst_path)
            } else {
                fs::copy(&src_path, &dst_path).map(|_| ())
            };
            if copy_res.is_err() {
                had_error = true;
            }
        }
    }

    rewrite_migrated_java_paths(&legacy_dir, &new_dir);

    if !had_error {
        let _ = fs::write(&sentinel, b"migrated-merge\n");
    }
}

fn merge_directory_safe(src_dir: &Path, dst_dir: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dst_dir)?;
    for entry in fs::read_dir(src_dir)? {
        let entry = entry?;
        let src_path = entry.path();
        let dst_path = dst_dir.join(entry.file_name());
        if dst_path.exists() {
            if src_path.is_dir() && dst_path.is_dir() {
                merge_directory_safe(&src_path, &dst_path)?;
            }
            continue;
        }
        if fs::rename(&src_path, &dst_path).is_err() {
            if src_path.is_dir() {
                copy_dir_recursive(&src_path, &dst_path)?;
            } else {
                fs::copy(&src_path, &dst_path)?;
            }
        }
    }
    Ok(())
}

fn copy_dir_recursive(src_dir: &Path, dst_dir: &Path) -> std::io::Result<()> {
    fs::create_dir_all(dst_dir)?;
    for entry in fs::read_dir(src_dir)? {
        let entry = entry?;
        let file_type = entry.file_type()?;
        if file_type.is_symlink() {
            continue;
        }
        let src_path = entry.path();
        let dst_path = dst_dir.join(entry.file_name());
        if file_type.is_dir() {
            copy_dir_recursive(&src_path, &dst_path)?;
        } else if file_type.is_file() && !dst_path.exists() {
            fs::copy(&src_path, &dst_path)?;
        }
    }
    Ok(())
}

/// Si alguna instancia guardó manualmente una ruta `javaPath` que apuntaba a los runtimes
/// administrados dentro de `com.orbitlauncher.app`, la reescribe a la ruta migrada.
fn rewrite_migrated_java_paths(legacy_dir: &Path, new_dir: &Path) {
    let instances_dir = new_dir.join("instances");
    let Ok(entries) = fs::read_dir(&instances_dir) else {
        return;
    };

    let legacy_prefix = legacy_dir.to_string_lossy().to_string();
    let new_prefix = new_dir.to_string_lossy().to_string();
    if legacy_prefix.is_empty() || legacy_prefix == new_prefix {
        return;
    }

    for entry in entries.flatten() {
        let meta_path: PathBuf = entry.path().join("instance.json");
        let Ok(raw) = fs::read_to_string(&meta_path) else {
            continue;
        };
        let Ok(mut val) = serde_json::from_str::<serde_json::Value>(&raw) else {
            continue;
        };
        let Some(java_path) = val.get("javaPath").and_then(|v| v.as_str()) else {
            continue;
        };
        if !java_path.starts_with(&legacy_prefix) {
            continue;
        }
        let updated = format!("{new_prefix}{}", &java_path[legacy_prefix.len()..]);
        if let Some(obj) = val.as_object_mut() {
            obj.insert("javaPath".to_string(), serde_json::Value::String(updated));
            if let Ok(serialized) = serde_json::to_string_pretty(&val) {
                let tmp_path = meta_path.with_extension("json.tmp");
                if fs::write(&tmp_path, serialized.as_bytes()).is_ok() {
                    if fs::rename(&tmp_path, &meta_path).is_err() {
                        let _ = fs::remove_file(&meta_path);
                        let _ = fs::rename(&tmp_path, &meta_path);
                    }
                }
            }
        }
    }
}

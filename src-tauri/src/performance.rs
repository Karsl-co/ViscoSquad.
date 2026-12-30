use std::collections::HashMap;

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sysinfo::System;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::fs;
use url::Url;

use crate::content::ContentState;
use crate::instances::{self, InstanceState};
use crate::java;
use crate::launcher::LauncherState;
use crate::models::{Instance, ModLoader, PerformanceProfile};
use crate::mods_manager;
use crate::security::{
    atomic_write_bytes, fetch_bytes_limited, hardened_http_client, safe_relative_path,
    send_with_retry, validate_https_url, verify_bytes_hash, ALLOWED_MODRINTH_HOSTS,
};

pub const MIN_SAFE_RAM_MB: u32 = 1024;
pub const MAX_RAM_RATIO_PERCENT: u64 = 75;
const MAX_BOOST_MOD_BYTES: usize = 64 * 1024 * 1024; // 64 MB

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HardwareRamInfo {
    pub total_mb: u32,
    pub available_mb: u32,
    pub min_safe_mb: u32,
    pub max_safe_mb: u32,
    pub total_gb: f64,
    pub available_gb: f64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PerformanceProfilePreset {
    pub id: PerformanceProfile,
    pub name: String,
    pub subtitle: String,
    pub description: String,
    pub recommended_ram_mb: u32,
    pub gc_engine: String,
    pub zgc_active: bool,
    pub flags_preview: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PerformanceOverview {
    pub hardware: HardwareRamInfo,
    pub presets: Vec<PerformanceProfilePreset>,
    pub active_profile: Option<PerformanceProfile>,
    pub current_memory_mb: Option<u32>,
    pub estimated_java_major: u32,
    pub fps_boost_supported: bool,
    pub loader: Option<ModLoader>,
    pub mc_version: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FpsBoostModStatus {
    pub slug: String,
    pub name: String,
    pub file_name: Option<String>,
    pub version_number: Option<String>,
    pub installed: bool,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FpsBoostResult {
    pub installed: Vec<FpsBoostModStatus>,
    pub skipped: Vec<FpsBoostModStatus>,
    pub total_installed: usize,
}

/// Detecta la memoria RAM física total y disponible usando `sysinfo`,
/// calculando el techo estricto del 75 % (nunca menor a 1024 MB).
pub fn detect_hardware_ram() -> HardwareRamInfo {
    let mut sys = System::new();
    sys.refresh_memory();

    let raw_total_mb = (sys.total_memory() / (1024 * 1024)) as u32;
    let raw_avail_mb = (sys.available_memory() / (1024 * 1024)) as u32;

    let total_mb = if raw_total_mb >= MIN_SAFE_RAM_MB {
        raw_total_mb
    } else {
        4096
    };
    let available_mb = raw_avail_mb.min(total_mb);

    let max_safe_mb = (((total_mb as u64) * MAX_RAM_RATIO_PERCENT) / 100) as u32;
    let max_safe_mb = max_safe_mb.max(MIN_SAFE_RAM_MB);

    HardwareRamInfo {
        total_mb,
        available_mb,
        min_safe_mb: MIN_SAFE_RAM_MB,
        max_safe_mb,
        total_gb: ((total_mb as f64 / 1024.0) * 10.0).round() / 10.0,
        available_gb: ((available_mb as f64 / 1024.0) * 10.0).round() / 10.0,
    }
}

/// Regla de seguridad estricta de Orbyn Launcher:
/// Nunca permite asignar menos de `1024 MB` ni más del `75 %` de la RAM física total.
pub fn clamp_safe_ram_mb(requested_mb: u32, ram: &HardwareRamInfo) -> u32 {
    requested_mb.clamp(ram.min_safe_mb, ram.max_safe_mb)
}

pub fn recommended_ram_for_profile(profile: PerformanceProfile, ram: &HardwareRamInfo) -> u32 {
    let target = match profile {
        PerformanceProfile::Light => {
            if ram.total_mb <= 4096 {
                2048
            } else if ram.total_mb <= 8192 {
                2560
            } else {
                3072
            }
        }
        PerformanceProfile::Competitive => {
            if ram.total_mb <= 8192 {
                4096
            } else if ram.total_mb <= 12288 {
                5120
            } else {
                6144
            }
        }
        PerformanceProfile::Ultra => {
            if ram.total_mb >= 32768 {
                12288
            } else if ram.total_mb >= 24576 {
                10240
            } else if ram.total_mb >= 16384 {
                8192
            } else {
                6144
            }
        }
    };
    clamp_safe_ram_mb(target, ram)
}

/// Devuelve los flags JVM reales del perfil adaptados a la versión exacta de Java detectada.
/// - Java 21–24 en `Ultra`: activa ZGC Generacional (`-XX:+UseZGC -XX:+ZGenerational`).
/// - Java 25+ en `Ultra`: usa `-XX:+UseZGC` (JEP 490 convirtió ZGC en generacional por defecto).
/// - Java 8/17 en `Ultra`: fallback seguro a G1GC de alto rendimiento para evitar errores de arranque.
pub fn jvm_flags_for_profile(profile: PerformanceProfile, java_major: u32) -> Vec<String> {
    let raw: &[&str] = match profile {
        PerformanceProfile::Light => &[
            "-XX:+UseG1GC",
            "-XX:+ParallelRefProcEnabled",
            "-XX:MaxGCPauseMillis=50",
            "-XX:+UnlockExperimentalVMOptions",
            "-XX:+DisableExplicitGC",
            "-XX:G1NewSizePercent=20",
            "-XX:G1ReservePercent=20",
            "-XX:G1HeapRegionSize=32M",
            "-XX:G1HeapWastePercent=5",
            "-XX:G1MixedGCCountTarget=4",
        ],
        PerformanceProfile::Competitive => &[
            "-XX:+UseG1GC",
            "-XX:+ParallelRefProcEnabled",
            "-XX:MaxGCPauseMillis=35",
            "-XX:+UnlockExperimentalVMOptions",
            "-XX:+DisableExplicitGC",
            "-XX:+AlwaysPreTouch",
            "-XX:G1NewSizePercent=30",
            "-XX:G1MaxNewSizePercent=40",
            "-XX:G1HeapRegionSize=16M",
            "-XX:G1ReservePercent=20",
            "-XX:G1HeapWastePercent=5",
            "-XX:G1MixedGCCountTarget=4",
            "-XX:InitiatingHeapOccupancyPercent=15",
            "-XX:SurvivorRatio=32",
            "-XX:+PerfDisableSharedMem",
            "-XX:MaxTenuringThreshold=1",
        ],
        PerformanceProfile::Ultra => {
            if java_major >= 25 {
                &[
                    "-XX:+UseZGC",
                    "-XX:+AlwaysPreTouch",
                    "-XX:+DisableExplicitGC",
                    "-XX:+PerfDisableSharedMem",
                ]
            } else if java_major >= 21 {
                &[
                    "-XX:+UseZGC",
                    "-XX:+ZGenerational",
                    "-XX:+AlwaysPreTouch",
                    "-XX:+DisableExplicitGC",
                    "-XX:+PerfDisableSharedMem",
                ]
            } else {
                &[
                    "-XX:+UseG1GC",
                    "-XX:+ParallelRefProcEnabled",
                    "-XX:MaxGCPauseMillis=100",
                    "-XX:+UnlockExperimentalVMOptions",
                    "-XX:+DisableExplicitGC",
                    "-XX:+AlwaysPreTouch",
                    "-XX:G1NewSizePercent=35",
                    "-XX:G1MaxNewSizePercent=45",
                    "-XX:G1HeapRegionSize=16M",
                    "-XX:G1ReservePercent=15",
                    "-XX:G1HeapWastePercent=5",
                    "-XX:InitiatingHeapOccupancyPercent=20",
                ]
            }
        }
    };

    raw.iter().map(|flag| (*flag).to_string()).collect()
}

pub fn user_args_override_gc(extra_jvm_args: Option<&str>) -> bool {
    let Some(raw) = extra_jvm_args else {
        return false;
    };
    raw.split_whitespace().any(|flag| {
        let lower = flag.to_ascii_lowercase();
        lower.starts_with("-xx:+useg1gc")
            || lower.starts_with("-xx:+usezgc")
            || lower.starts_with("-xx:+useshenandoahgc")
            || lower.starts_with("-xx:+useparallelgc")
            || lower.starts_with("-xx:+useserialgc")
    })
}

fn estimate_java_major_from_version_str(mc_version: &str) -> u32 {
    let parts: Vec<u32> = mc_version
        .split('.')
        .take(3)
        .filter_map(|p| {
            let digits: String = p.chars().take_while(|c| c.is_ascii_digit()).collect();
            digits.parse::<u32>().ok()
        })
        .collect();

    match parts.as_slice() {
        [major, ..] if *major >= 26 => 25,
        [1, minor, patch, ..] if *minor >= 21 || (*minor == 20 && *patch >= 5) => 21,
        [1, minor, ..] if *minor >= 21 => 21,
        [1, minor, ..] if *minor >= 17 => 17,
        _ => 8,
    }
}

async fn resolve_estimated_java_major(app: &AppHandle, mc_version: Option<&str>) -> u32 {
    let Some(ver) = mc_version else {
        return 21;
    };
    if let Ok(app_data) = app.path().app_data_dir() {
        if let Ok(safe_ver) = safe_relative_path(ver) {
            let version_json = app_data
                .join("minecraft_core")
                .join("versions")
                .join(safe_ver)
                .join(format!("{ver}.json"));
            if let Ok(raw) = fs::read_to_string(&version_json).await {
                if let Ok(parsed) = serde_json::from_str::<Value>(&raw) {
                    if let Some(major) = parsed["javaVersion"]["majorVersion"].as_u64() {
                        return java::canonical_java_major(major as u32);
                    }
                }
            }
        }
    }
    estimate_java_major_from_version_str(ver)
}

fn build_presets(ram: &HardwareRamInfo, java_major: u32) -> Vec<PerformanceProfilePreset> {
    let zgc_active = java_major >= 21;
    let ultra_gc_label = if java_major >= 25 {
        "ZGC Generacional (Java 25+)"
    } else if java_major >= 21 {
        "ZGC Generacional (Java 21)"
    } else {
        "G1GC Alto Rendimiento (Fallback Java 8/17)"
    };

    vec![
        PerformanceProfilePreset {
            id: PerformanceProfile::Light,
            name: "Modo Ligero".to_string(),
            subtitle: "PC Modesta / Bajo Consumo".to_string(),
            description: "RAM conservadora y G1GC calibrado para evitar tirones y dejar memoria libre al sistema en equipos de 4–8 GB.".to_string(),
            recommended_ram_mb: recommended_ram_for_profile(PerformanceProfile::Light, ram),
            gc_engine: "G1GC Conservador (50 ms)".to_string(),
            zgc_active: false,
            flags_preview: jvm_flags_for_profile(PerformanceProfile::Light, java_major),
        },
        PerformanceProfilePreset {
            id: PerformanceProfile::Competitive,
            name: "Competitivo FPS".to_string(),
            subtitle: "Baja Latencia · PvP / Servers".to_string(),
            description: "RAM equilibrada y pausas mínimas del recolector de basura para maximizar estabilidad de frametime y fluidez.".to_string(),
            recommended_ram_mb: recommended_ram_for_profile(PerformanceProfile::Competitive, ram),
            gc_engine: "G1GC Baja Latencia (35 ms)".to_string(),
            zgc_active: false,
            flags_preview: jvm_flags_for_profile(PerformanceProfile::Competitive, java_major),
        },
        PerformanceProfilePreset {
            id: PerformanceProfile::Ultra,
            name: "Ultra / Shaders y Modpacks".to_string(),
            subtitle: "Máxima Capacidad · ZGC Automático".to_string(),
            description: "Asigna memoria amplia (respetando el tope seguro del 75 %) y activa ZGC Generacional automáticamente en Java 21+.".to_string(),
            recommended_ram_mb: recommended_ram_for_profile(PerformanceProfile::Ultra, ram),
            gc_engine: ultra_gc_label.to_string(),
            zgc_active,
            flags_preview: jvm_flags_for_profile(PerformanceProfile::Ultra, java_major),
        },
    ]
}

#[tauri::command]
pub async fn get_performance_overview(
    app: AppHandle,
    instance_id: Option<String>,
) -> Result<PerformanceOverview, String> {
    let hardware = detect_hardware_ram();

    let (active_profile, current_memory_mb, loader, mc_version) = if let Some(id) = instance_id {
        let dir = instances::instance_dir(&app, &id)?;
        let inst = instances::read_instance_file(&dir).await?;
        (
            inst.performance_profile,
            inst.memory_mb,
            Some(inst.loader),
            Some(inst.version),
        )
    } else {
        (None, None, None, None)
    };

    let estimated_java_major = resolve_estimated_java_major(&app, mc_version.as_deref()).await;
    let fps_boost_supported = matches!(loader, Some(ModLoader::Fabric) | Some(ModLoader::NeoForge));
    let presets = build_presets(&hardware, estimated_java_major);

    Ok(PerformanceOverview {
        hardware,
        presets,
        active_profile,
        current_memory_mb,
        estimated_java_major,
        fps_boost_supported,
        loader,
        mc_version,
    })
}

#[tauri::command]
pub async fn apply_performance_profile(
    app: AppHandle,
    state: State<'_, InstanceState>,
    instance_id: String,
    profile: PerformanceProfile,
) -> Result<Instance, String> {
    let hardware = detect_hardware_ram();
    let safe_ram = recommended_ram_for_profile(profile, &hardware);

    let updated = {
        let _guard = state.lock.lock().await;
        let dir = instances::instance_dir(&app, &instance_id)?;
        let mut instance = instances::read_instance_file(&dir).await?;
        instance.performance_profile = Some(profile);
        instance.memory_mb = Some(safe_ram);
        instances::write_instance_atomic(&dir, &instance).await?;
        instances::read_instance_file(&dir).await?
    };

    let _ = app.emit("instances-changed", ());
    Ok(updated)
}

#[tauri::command]
pub async fn clear_performance_profile(
    app: AppHandle,
    state: State<'_, InstanceState>,
    instance_id: String,
) -> Result<Instance, String> {
    let updated = {
        let _guard = state.lock.lock().await;
        let dir = instances::instance_dir(&app, &instance_id)?;
        let mut instance = instances::read_instance_file(&dir).await?;
        instance.performance_profile = None;
        instances::write_instance_atomic(&dir, &instance).await?;
        instances::read_instance_file(&dir).await?
    };

    let _ = app.emit("instances-changed", ());
    Ok(updated)
}

#[derive(Debug, Deserialize)]
struct ModrinthVersion {
    version_number: String,
    #[serde(default)]
    version_type: String,
    #[serde(default)]
    files: Vec<ModrinthVersionFile>,
}

#[derive(Debug, Deserialize)]
struct ModrinthVersionFile {
    url: String,
    filename: String,
    #[serde(default)]
    primary: bool,
    #[serde(default)]
    hashes: HashMap<String, String>,
}

/// Descarga e instala con 1 clic el paquete de optimización (Sodium, Lithium y FerriteCore)
/// desde la API oficial de Modrinth con verificación criptográfica de hashes (SHA-512/SHA-1).
#[tauri::command]
pub async fn install_fps_boost_pack(
    app: AppHandle,
    launcher_state: State<'_, LauncherState>,
    content_state: State<'_, ContentState>,
    instance_id: String,
) -> Result<FpsBoostResult, String> {
    let valid_id = instances::validate_instance_id(&instance_id)?;

    {
        let running = launcher_state.running.lock().await;
        if running.contains_key(&valid_id) {
            return Err(
                "No puedes instalar el Boost de FPS mientras la instancia está en ejecución."
                    .to_string(),
            );
        }
    }

    {
        let mut active = content_state.active_installs.lock().await;
        if !active.insert(valid_id.clone()) {
            return Err(
                "Ya hay una instalación de contenido en curso para esta instancia.".to_string(),
            );
        }
    }

    let result = install_fps_boost_guarded(&app, &valid_id).await;

    {
        let mut active = content_state.active_installs.lock().await;
        active.remove(&valid_id);
    }

    if result.is_ok() {
        let _ = app.emit("instances-changed", ());
    }

    result
}

async fn install_fps_boost_guarded(app: &AppHandle, valid_id: &str) -> Result<FpsBoostResult, String> {
    let inst_dir = instances::instance_dir(app, valid_id)?;
    let instance = instances::read_instance_file(&inst_dir).await?;

    let loader_slug = match instance.loader {
        ModLoader::Fabric => "fabric",
        ModLoader::NeoForge => "neoforge",
        _ => {
            return Err(
                "El Boost de FPS con 1 clic solo está disponible para instancias Fabric o NeoForge."
                    .to_string(),
            );
        }
    };

    let mods_dir = inst_dir.join("mods");
    fs::create_dir_all(&mods_dir)
        .await
        .map_err(|e| format!("No se pudo preparar la carpeta mods: {e}"))?;
    let canonical_mods = fs::canonicalize(&mods_dir)
        .await
        .map_err(|e| format!("No se pudo resolver la ruta de mods: {e}"))?;

    let client = hardened_http_client(30)?;
    const BOOST_MODS: &[(&str, &str)] = &[
        ("sodium", "Sodium"),
        ("lithium", "Lithium"),
        ("ferrite-core", "FerriteCore"),
    ];

    let loaders_param = format!("[\"{loader_slug}\"]");
    let game_versions_param = format!("[\"{}\"]", instance.version);

    let mut installed = Vec::new();
    let mut skipped = Vec::new();

    for (slug, display_name) in BOOST_MODS {
        let base_url = format!("https://api.modrinth.com/v2/project/{slug}/version");
        let parsed_url = match Url::parse_with_params(
            &base_url,
            &[
                ("loaders", loaders_param.as_str()),
                ("game_versions", game_versions_param.as_str()),
            ],
        ) {
            Ok(u) => u,
            Err(_) => {
                skipped.push(FpsBoostModStatus {
                    slug: (*slug).to_string(),
                    name: (*display_name).to_string(),
                    file_name: None,
                    version_number: None,
                    installed: false,
                    message: "No se pudo construir la consulta de Modrinth.".to_string(),
                });
                continue;
            }
        };

        let url_str = parsed_url.as_str();
        if let Err(err) = validate_https_url(url_str, ALLOWED_MODRINTH_HOSTS) {
            skipped.push(FpsBoostModStatus {
                slug: (*slug).to_string(),
                name: (*display_name).to_string(),
                file_name: None,
                version_number: None,
                installed: false,
                message: err,
            });
            continue;
        }

        let resp = match send_with_retry(|| client.get(url_str).send()).await {
            Ok(r) => r,
            Err(err) => {
                skipped.push(FpsBoostModStatus {
                    slug: (*slug).to_string(),
                    name: (*display_name).to_string(),
                    file_name: None,
                    version_number: None,
                    installed: false,
                    message: err,
                });
                continue;
            }
        };

        if !resp.status().is_success() {
            skipped.push(FpsBoostModStatus {
                slug: (*slug).to_string(),
                name: (*display_name).to_string(),
                file_name: None,
                version_number: None,
                installed: false,
                message: format!("Modrinth devolvió HTTP {}.", resp.status()),
            });
            continue;
        }

        let versions: Vec<ModrinthVersion> = match resp.json().await {
            Ok(v) => v,
            Err(e) => {
                skipped.push(FpsBoostModStatus {
                    slug: (*slug).to_string(),
                    name: (*display_name).to_string(),
                    file_name: None,
                    version_number: None,
                    installed: false,
                    message: format!("Respuesta inválida de Modrinth: {e}"),
                });
                continue;
            }
        };

        let selected = versions
            .iter()
            .find(|v| v.version_type.eq_ignore_ascii_case("release"))
            .or_else(|| {
                versions
                    .iter()
                    .find(|v| v.version_type.eq_ignore_ascii_case("beta"))
            })
            .or_else(|| versions.first());

        let Some(ver) = selected else {
            skipped.push(FpsBoostModStatus {
                slug: (*slug).to_string(),
                name: (*display_name).to_string(),
                file_name: None,
                version_number: None,
                installed: false,
                message: format!(
                    "Sin versión compatible para {} {} todavía.",
                    instance.loader.as_str(),
                    instance.version
                ),
            });
            continue;
        };

        let Some(file) = ver
            .files
            .iter()
            .find(|f| f.primary && f.filename.to_ascii_lowercase().ends_with(".jar"))
            .or_else(|| {
                ver.files
                    .iter()
                    .find(|f| f.filename.to_ascii_lowercase().ends_with(".jar"))
            })
        else {
            skipped.push(FpsBoostModStatus {
                slug: (*slug).to_string(),
                name: (*display_name).to_string(),
                file_name: None,
                version_number: Some(ver.version_number.clone()),
                installed: false,
                message: "La versión no incluye un archivo .jar descargable.".to_string(),
            });
            continue;
        };

        let safe_name = match mods_manager::validate_mod_file_name(&file.filename) {
            Ok(n) => n,
            Err(err) => {
                skipped.push(FpsBoostModStatus {
                    slug: (*slug).to_string(),
                    name: (*display_name).to_string(),
                    file_name: None,
                    version_number: Some(ver.version_number.clone()),
                    installed: false,
                    message: err,
                });
                continue;
            }
        };

        let bytes = match fetch_bytes_limited(
            &client,
            &file.url,
            ALLOWED_MODRINTH_HOSTS,
            MAX_BOOST_MOD_BYTES,
        )
        .await
        {
            Ok(b) => b,
            Err(err) => {
                skipped.push(FpsBoostModStatus {
                    slug: (*slug).to_string(),
                    name: (*display_name).to_string(),
                    file_name: Some(safe_name),
                    version_number: Some(ver.version_number.clone()),
                    installed: false,
                    message: err,
                });
                continue;
            }
        };

        let hash_check = if let Some(sha512) = file.hashes.get("sha512") {
            verify_bytes_hash(&bytes, sha512, "sha512")
        } else if let Some(sha1) = file.hashes.get("sha1") {
            verify_bytes_hash(&bytes, sha1, "sha1")
        } else {
            Err("El archivo remoto carece de hash verificable (SHA-512 / SHA-1).".to_string())
        };

        if let Err(err) = hash_check {
            skipped.push(FpsBoostModStatus {
                slug: (*slug).to_string(),
                name: (*display_name).to_string(),
                file_name: Some(safe_name),
                version_number: Some(ver.version_number.clone()),
                installed: false,
                message: err,
            });
            continue;
        }

        let dest = canonical_mods.join(&safe_name);
        if dest.parent() != Some(canonical_mods.as_path()) {
            skipped.push(FpsBoostModStatus {
                slug: (*slug).to_string(),
                name: (*display_name).to_string(),
                file_name: Some(safe_name),
                version_number: Some(ver.version_number.clone()),
                installed: false,
                message: "Ruta de destino fuera de la carpeta mods.".to_string(),
            });
            continue;
        }

        if let Err(err) = atomic_write_bytes(&dest, &bytes).await {
            skipped.push(FpsBoostModStatus {
                slug: (*slug).to_string(),
                name: (*display_name).to_string(),
                file_name: Some(safe_name),
                version_number: Some(ver.version_number.clone()),
                installed: false,
                message: err,
            });
            continue;
        }

        installed.push(FpsBoostModStatus {
            slug: (*slug).to_string(),
            name: (*display_name).to_string(),
            file_name: Some(safe_name),
            version_number: Some(ver.version_number.clone()),
            installed: true,
            message: "Instalado y verificado correctamente.".to_string(),
        });
    }

    if installed.is_empty() && !skipped.is_empty() {
        return Err(format!(
            "No se encontró ningún mod del Boost de FPS compatible con {} {}.",
            instance.loader.as_str(),
            instance.version
        ));
    }

    let total_installed = installed.len();
    Ok(FpsBoostResult {
        installed,
        skipped,
        total_installed,
    })
}

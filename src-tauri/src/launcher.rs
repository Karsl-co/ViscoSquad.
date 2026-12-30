use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex as StdMutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::fs;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::Command as AsyncCommand;
use tokio::sync::{oneshot, Mutex};

use crate::auth;
use crate::content::ContentState;
use crate::discord::DiscordState;
use crate::downloader::{check_rules, maven_coordinate_to_path};
use crate::instances;
use crate::java;
use crate::models::AccountKind;
use crate::performance;
use crate::security::{redact_sensitive_log, safe_relative_path};

pub struct LauncherState {
    pub running: Arc<Mutex<HashMap<String, Arc<StdMutex<Option<oneshot::Sender<()>>>>>>>,
}

impl Default for LauncherState {
    fn default() -> Self {
        Self {
            running: Arc::new(Mutex::new(HashMap::new())),
        }
    }
}

fn is_safe_user_jvm_flag(flag: &str) -> bool {
    if !flag.starts_with('-') || flag.len() > 256 || flag.contains('\0') {
        return false;
    }
    let lower = flag.to_ascii_lowercase();
    const FORBIDDEN_PREFIXES: &[&str] = &[
        "-xmx",
        "-xms",
        "-javaagent",
        "-agentlib",
        "-agentpath",
        "-xx:onoutofmemoryerror",
        "-xx:onerror",
        "-xx:heapdumppath",
        "-xx:errorfile",
        "-xbootclasspath",
        "-cp",
        "-classpath",
        "--class-path",
        "-jar",
    ];
    !FORBIDDEN_PREFIXES.iter().any(|p| lower.starts_with(p))
}

/// Configuración segura enviada desde el frontend.
/// Por seguridad, nunca acepta `access_token` desde el WebView; el token oficial se lee
/// exclusivamente desde el llavero del sistema (`keyring`) en Rust usando `account_id`.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LaunchConfig {
    pub instance_id: String,
    pub account_id: String,
    pub ram_mb: u32,
    pub java_path: Option<String>,
    #[serde(default)]
    pub server_address: Option<String>,
    #[serde(default)]
    pub server_name: Option<String>,
}

fn supports_quick_play_multiplayer(mc_version: &str, version_json: &Value) -> bool {
    if let Some(arr) = version_json["arguments"]["game"].as_array() {
        let mentions_qp = arr.iter().any(|item| {
            item.as_str()
                .map(|s| s == "--quickPlayMultiplayer")
                .unwrap_or(false)
                || item
                    .get("value")
                    .and_then(|v| v.as_array())
                    .map(|vals| vals.iter().any(|v| v.as_str() == Some("--quickPlayMultiplayer")))
                    .unwrap_or(false)
        });
        if mentions_qp {
            return true;
        }
    }

    let parts: Vec<u32> = mc_version
        .split('.')
        .take(3)
        .filter_map(|p| {
            let digits: String = p.chars().take_while(|c| c.is_ascii_digit()).collect();
            digits.parse::<u32>().ok()
        })
        .collect();
    match parts.as_slice() {
        [major, ..] if *major >= 26 => true,
        [1, minor, ..] if *minor >= 20 => true,
        _ => false,
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameLogEvent {
    pub instance_id: String,
    pub level: String,
    pub line: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CrashDiagnostic {
    pub instance_id: String,
    pub error_type: String,
    pub title: String,
    pub solution: String,
    pub missing_mod: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GameExitEvent {
    pub instance_id: String,
    pub exit_code: i32,
    pub duration_seconds: u64,
}

fn expand_argument_list(
    args_val: Option<&Value>,
    vars: &HashMap<&str, String>,
) -> Vec<String> {
    let Some(array) = args_val.and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut expanded = Vec::new();
    for item in array {
        if let Some(s) = item.as_str() {
            expanded.push(substitute_vars(s, vars));
        } else if let Some(obj) = item.as_object() {
            if !check_rules(obj.get("rules")) {
                continue;
            }
            match obj.get("value") {
                Some(Value::String(s)) => expanded.push(substitute_vars(s, vars)),
                Some(Value::Array(vals)) => {
                    for v in vals {
                        if let Some(s) = v.as_str() {
                            expanded.push(substitute_vars(s, vars));
                        }
                    }
                }
                _ => {}
            }
        }
    }
    expanded
}

fn substitute_vars(template: &str, vars: &HashMap<&str, String>) -> String {
    let mut out = template.to_string();
    for (key, value) in vars {
        let needle = format!("${{{key}}}");
        if out.contains(&needle) {
            out = out.replace(&needle, value);
        }
    }
    out
}

fn split_legacy_arguments(raw: &str, vars: &HashMap<&str, String>) -> Vec<String> {
    raw.split_whitespace()
        .map(|token| substitute_vars(token, vars))
        .collect()
}

fn library_key(lib: &Value) -> Option<String> {
    let name = lib.get("name").and_then(|v| v.as_str())?;
    let coord = name.split('@').next().unwrap_or(name);
    let parts: Vec<&str> = coord.split(':').collect();
    if parts.len() < 3 {
        return None;
    }
    let classifier = parts.get(3).copied().unwrap_or("");
    Some(format!("{}:{}:{}", parts[0], parts[1], classifier))
}

fn resolve_library_disk_path(lib: &Value, libraries_dir: &Path) -> Option<PathBuf> {
    if let Some(rel) = lib["downloads"]["artifact"]["path"].as_str() {
        if let Ok(clean) = safe_relative_path(rel) {
            return Some(libraries_dir.join(clean));
        }
    }
    if let Some(name) = lib["name"].as_str() {
        if let Ok(rel) = maven_coordinate_to_path(name) {
            if let Ok(clean) = safe_relative_path(&rel) {
                return Some(libraries_dir.join(clean));
            }
        }
    }
    None
}

fn analyze_crash_logs(instance_id: &str, logs: &[String]) -> Option<CrashDiagnostic> {
    let full_text = logs.join("\n");

    if full_text.contains("UnsupportedClassVersionError") {
        return Some(CrashDiagnostic {
            instance_id: instance_id.to_string(),
            error_type: "JAVA_VERSION_MISMATCH".to_string(),
            title: "Versión de Java incompatible".to_string(),
            solution: "Esta versión de Minecraft requiere una versión más reciente de Java (Java 17 o Java 21). Cambia el ejecutable de Java en Ajustes.".to_string(),
            missing_mod: None,
        });
    }

    if full_text.contains("OutOfMemoryError") {
        return Some(CrashDiagnostic {
            instance_id: instance_id.to_string(),
            error_type: "OUT_OF_MEMORY".to_string(),
            title: "Memoria RAM insuficiente".to_string(),
            solution: "Minecraft agotó la memoria asignada. Aumenta el límite de RAM en Ajustes (4 GB o más para modpacks).".to_string(),
            missing_mod: None,
        });
    }

    if full_text.contains("ModResolutionException")
        || full_text.contains("Missing or unsupported mandatory dependencies")
        || full_text.contains("Missing language")
    {
        let missing = logs
            .iter()
            .find(|l| {
                l.contains("Mod ID:")
                    || l.contains("requires version")
                    || l.contains("Install ")
                    || l.contains("Missing")
            })
            .cloned();
        return Some(CrashDiagnostic {
            instance_id: instance_id.to_string(),
            error_type: "MISSING_MOD_DEPENDENCY".to_string(),
            title: "Falta una dependencia de mod".to_string(),
            solution: "Uno de los mods instalados necesita una librería adicional (como Fabric API, GeckoLib o Cloth Config) o una versión distinta.".to_string(),
            missing_mod: missing,
        });
    }

    if full_text.contains("GLFW error") || full_text.contains("WGL: The driver does not appear to support OpenGL") {
        return Some(CrashDiagnostic {
            instance_id: instance_id.to_string(),
            error_type: "OPENGL_DRIVER_ERROR".to_string(),
            title: "Error de gráficos OpenGL / Drivers".to_string(),
            solution: "Actualiza los drivers de tu tarjeta gráfica o verifica que tu GPU soporte OpenGL 3.2+.".to_string(),
            missing_mod: None,
        });
    }

    if full_text.contains("MixinApplyError") || full_text.contains("MixinTransformerError") {
        return Some(CrashDiagnostic {
            instance_id: instance_id.to_string(),
            error_type: "MOD_MIXIN_CONFLICT".to_string(),
            title: "Conflicto entre mods (Mixin)".to_string(),
            solution: "Dos mods en esta instancia son incompatibles entre sí o con la versión actual de Minecraft. Revisa la carpeta mods/.".to_string(),
            missing_mod: logs.iter().find(|l| l.contains("from mod")).cloned(),
        });
    }

    None
}

fn push_log_bounded(store: &Arc<StdMutex<Vec<String>>>, line: String) {
    if let Ok(mut guard) = store.lock() {
        if guard.len() >= 500 {
            guard.remove(0);
        }
        guard.push(line);
    }
}

#[tauri::command]
pub async fn get_running_instances(state: State<'_, LauncherState>) -> Result<Vec<String>, String> {
    let map = state.running.lock().await;
    Ok(map.keys().cloned().collect())
}

#[tauri::command]
pub async fn stop_minecraft_instance(
    state: State<'_, LauncherState>,
    instance_id: String,
) -> Result<bool, String> {
    let valid_id = instances::validate_instance_id(&instance_id)?;
    let handle = {
        let map = state.running.lock().await;
        map.get(&valid_id).cloned()
    };

    if let Some(kill_slot) = handle {
        let tx = kill_slot.lock().ok().and_then(|mut guard| guard.take());
        if let Some(sender) = tx {
            let _ = sender.send(());
            return Ok(true);
        }
    }

    Ok(false)
}

#[tauri::command]
pub async fn launch_minecraft_instance(
    app: AppHandle,
    state: State<'_, LauncherState>,
    content_state: State<'_, ContentState>,
    config: LaunchConfig,
) -> Result<(), String> {
    let valid_id = instances::validate_instance_id(&config.instance_id)?;

    // Impedir arranque mientras se instala contenido o la instancia ya está arrancando/ejecutándose
    let active_installs = content_state.active_installs.lock().await;
    {
        if active_installs.contains(&valid_id) {
            return Err(
                "Esta instancia se está instalando actualmente. Espera a que termine antes de jugar."
                    .to_string(),
            );
        }
    }

    // Reservar atómicamente el slot ANTES de cualquier E/S o llamada de red (elimina ventana TOCTOU)
    let kill_slot: Arc<StdMutex<Option<oneshot::Sender<()>>>> = Arc::new(StdMutex::new(None));
    {
        let mut running = state.running.lock().await;
        if running.contains_key(&valid_id) {
            return Err("Esta instancia ya se encuentra en ejecución.".to_string());
        }
        running.insert(valid_id.clone(), kill_slot.clone());
    }
    drop(active_installs);

    let launch_res = launch_minecraft_reserved(&app, &state, &valid_id, &kill_slot, config).await;
    if launch_res.is_err() {
        let mut running = state.running.lock().await;
        running.remove(&valid_id);
    }
    launch_res
}

async fn launch_minecraft_reserved(
    app: &AppHandle,
    state: &LauncherState,
    valid_id: &str,
    kill_slot: &Arc<StdMutex<Option<oneshot::Sender<()>>>>,
    config: LaunchConfig,
) -> Result<(), String> {
    let instance_dir = instances::instance_dir(app, valid_id)?;
    let instance = instances::read_instance_file(&instance_dir).await?;

    // Resolver cuenta y credenciales exclusivamente en Rust (nunca desde el frontend)
    let account = auth::get_account_by_id(app, &config.account_id).await?;
    let (auth_uuid, access_token, user_type) = match account.kind {
        AccountKind::Microsoft => {
            let token = auth::get_valid_minecraft_token(&account.id).await?;
            (account.id.replace('-', ""), token, "msa".to_string())
        }
        AccountKind::Offline => (
            account.id.replace('-', ""),
            "0".to_string(),
            "legacy".to_string(),
        ),
    };

    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("No se pudo resolver app_data_dir: {e}"))?;
    let core_dir = app_data.join("minecraft_core");
    let versions_dir = core_dir
        .join("versions")
        .join(safe_relative_path(&instance.version)?);
    let libraries_dir = core_dir.join("libraries");
    let inst_natives_dir = instance_dir.join("natives");
    let natives_dir = if fs::try_exists(&inst_natives_dir).await.unwrap_or(false) {
        inst_natives_dir
    } else {
        versions_dir.join("natives")
    };
    let assets_dir = core_dir.join("assets");

    let version_json_path = versions_dir.join(format!("{}.json", instance.version));
    let version_raw = fs::read_to_string(&version_json_path)
        .await
        .map_err(|_| {
            "Esta instancia todavía no está instalada en disco. Instálala primero antes de jugar."
                .to_string()
        })?;
    let version_json: Value = serde_json::from_str(&version_raw)
        .map_err(|e| format!("Perfil de versión corrupto: {e}"))?;

    let client_jar = versions_dir.join(format!("{}.jar", instance.version));
    if !fs::try_exists(&client_jar).await.unwrap_or(false) {
        return Err("Falta el archivo client.jar. Reinstala la instancia.".to_string());
    }

    // Verificar, seleccionar y (si falta) descargar automáticamente la versión exacta de Java requerida (8/17/21/25)
    let required_java = version_json["javaVersion"]["majorVersion"]
        .as_u64()
        .unwrap_or(8) as u32;
    let target_java = java::canonical_java_major(required_java);
    let _ = app.emit(
        "game-log",
        GameLogEvent {
            instance_id: valid_id.to_string(),
            level: "INFO".to_string(),
            line: format!(
                "Verificando runtime Java {target_java} para Minecraft {}...",
                instance.version
            ),
        },
    );
    let (java_bin, detected_java) = java::resolve_best_java(
        app,
        instance.java_path.as_deref(),
        config.java_path.as_deref(),
        required_java,
    )
    .await?;

    let loader_profile_path = instance_dir.join("loader_profile.json");
    let loader_json: Option<Value> = if fs::try_exists(&loader_profile_path).await.unwrap_or(false) {
        let content = fs::read_to_string(&loader_profile_path)
            .await
            .map_err(|e| format!("No se pudo leer loader_profile.json: {e}"))?;
        Some(
            serde_json::from_str(&content)
                .map_err(|e| format!("loader_profile.json inválido: {e}"))?,
        )
    } else {
        None
    };

    // Construir Classpath priorizando el cargador de mods y evitando colisiones de artefactos
    let mut cp_entries: Vec<PathBuf> = Vec::new();
    let mut seen_keys: HashSet<String> = HashSet::new();
    let mut seen_paths: HashSet<PathBuf> = HashSet::new();

    if let Some(ref l_json) = loader_json {
        if let Some(libs) = l_json["libraries"].as_array() {
            for lib in libs {
                if !check_rules(lib.get("rules")) {
                    continue;
                }
                if let Some(p) = resolve_library_disk_path(lib, &libraries_dir) {
                    if fs::try_exists(&p).await.unwrap_or(false) && seen_paths.insert(p.clone()) {
                        if let Some(k) = library_key(lib) {
                            seen_keys.insert(k);
                        }
                        cp_entries.push(p);
                    }
                }
            }
        }
    }

    if let Some(libs) = version_json["libraries"].as_array() {
        for lib in libs {
            if !check_rules(lib.get("rules")) {
                continue;
            }
            if let Some(k) = library_key(lib) {
                if seen_keys.contains(&k) {
                    continue;
                }
            }
            if let Some(p) = resolve_library_disk_path(lib, &libraries_dir) {
                if fs::try_exists(&p).await.unwrap_or(false) && seen_paths.insert(p.clone()) {
                    cp_entries.push(p);
                }
            }
        }
    }

    cp_entries.push(client_jar);

    let sep = if cfg!(target_os = "windows") { ";" } else { ":" };
    let classpath = cp_entries
        .iter()
        .map(|p| p.to_string_lossy().to_string())
        .collect::<Vec<_>>()
        .join(sep);

    let main_class = loader_json
        .as_ref()
        .and_then(|l| l["mainClass"].as_str())
        .or_else(|| version_json["mainClass"].as_str())
        .ok_or("No se encontró mainClass en el perfil de Minecraft.")?
        .to_string();

    let asset_index = version_json["assetIndex"]["id"]
        .as_str()
        .unwrap_or(&instance.version)
        .to_string();
    let virtual_assets = assets_dir
        .join("virtual")
        .join(safe_relative_path(&asset_index)?);
    let game_assets = if fs::try_exists(&virtual_assets).await.unwrap_or(false) {
        virtual_assets
    } else {
        instance_dir.join("resources")
    };

    let version_type = loader_json
        .as_ref()
        .and_then(|l| l["type"].as_str())
        .or_else(|| version_json["type"].as_str())
        .unwrap_or("release")
        .to_string();

    let mut vars: HashMap<&str, String> = HashMap::new();
    vars.insert("auth_player_name", account.username.clone());
    vars.insert("auth_uuid", auth_uuid.clone());
    vars.insert("auth_access_token", access_token.clone());
    vars.insert(
        "auth_session",
        if access_token == "0" {
            "0".to_string()
        } else {
            format!("token:{access_token}:{auth_uuid}")
        },
    );
    vars.insert("user_type", user_type);
    vars.insert("user_properties", "{}".to_string());
    vars.insert("version_name", instance.version.clone());
    vars.insert("version_type", version_type);
    vars.insert(
        "game_directory",
        instance_dir.to_string_lossy().to_string(),
    );
    vars.insert("assets_root", assets_dir.to_string_lossy().to_string());
    vars.insert("assets_index_name", asset_index);
    vars.insert("game_assets", game_assets.to_string_lossy().to_string());
    vars.insert(
        "natives_directory",
        natives_dir.to_string_lossy().to_string(),
    );
    vars.insert(
        "library_directory",
        libraries_dir.to_string_lossy().to_string(),
    );
    vars.insert("classpath", classpath);
    vars.insert("classpath_separator", sep.to_string());
    vars.insert("launcher_name", "OrbynLauncher".to_string());
    vars.insert(
        "launcher_version",
        app.package_info().version.to_string(),
    );
    vars.insert("clientid", String::new());
    vars.insert("auth_xuid", String::new());

    // Regla estricta de seguridad de RAM: nunca < 1024 MB ni > 75 % de la RAM física total.
    let hardware_ram = performance::detect_hardware_ram();
    let requested_ram = instance.memory_mb.unwrap_or(config.ram_mb);
    let effective_ram = performance::clamp_safe_ram_mb(requested_ram, &hardware_ram);
    let min_ram = effective_ram.min(1024);

    let mut jvm_args: Vec<String> = vec![
        format!("-Xms{min_ram}M"),
        format!("-Xmx{effective_ram}M"),
    ];

    if let Some(profile) = instance.performance_profile {
        if !performance::user_args_override_gc(instance.jvm_args.as_deref()) {
            jvm_args.extend(performance::jvm_flags_for_profile(profile, detected_java));
        }
    }

    if let Some(ref extra_jvm) = instance.jvm_args {
        for flag in extra_jvm.split_whitespace() {
            if is_safe_user_jvm_flag(flag) {
                jvm_args.push(flag.to_string());
            }
        }
    }

    let vanilla_jvm = expand_argument_list(version_json["arguments"].get("jvm"), &vars);
    #[cfg(target_os = "macos")]
    {
        if !vanilla_jvm.iter().any(|a| a == "-XstartOnFirstThread") {
            jvm_args.push("-XstartOnFirstThread".to_string());
        }
    }

    if vanilla_jvm.is_empty() {
        jvm_args.push(format!("-Djava.library.path={}", natives_dir.display()));
        jvm_args.push("-cp".to_string());
        jvm_args.push(vars["classpath"].clone());
    } else {
        jvm_args.extend(vanilla_jvm);
    }

    if let Some(ref l_json) = loader_json {
        jvm_args.extend(expand_argument_list(l_json["arguments"].get("jvm"), &vars));
    }

    let mut game_args = expand_argument_list(version_json["arguments"].get("game"), &vars);
    if game_args.is_empty() {
        if let Some(legacy) = version_json["minecraftArguments"].as_str() {
            game_args = split_legacy_arguments(legacy, &vars);
        }
    }
    if let Some(ref l_json) = loader_json {
        if let Some(legacy_override) = l_json["minecraftArguments"].as_str() {
            game_args = split_legacy_arguments(legacy_override, &vars);
        } else {
            game_args.extend(expand_argument_list(l_json["arguments"].get("game"), &vars));
        }
    }

    let skin_pack_active = match crate::skins::sync_instance_skin_pack(
        app,
        &instance_dir,
        &instance.version,
        &account,
    )
    .await
    {
        Ok(active) => active,
        Err(err) => {
            let _ = app.emit(
                "game-log",
                GameLogEvent {
                    instance_id: valid_id.to_string(),
                    level: "WARN".to_string(),
                    line: format!("Aviso al sincronizar skin local: {err}"),
                },
            );
            false
        }
    };

    let mut direct_join_note = String::new();
    if let Some(raw_server) = config
        .server_address
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let parsed = crate::servers::parse_server_address(raw_server)?;
        let srv_label = config
            .server_name
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(&parsed.display_address);

        let _ = crate::servers::upsert_server_in_instance_dir(
            &instance_dir,
            srv_label,
            &parsed.display_address,
        )
        .await;

        if supports_quick_play_multiplayer(&instance.version, &version_json) {
            game_args.push("--quickPlayMultiplayer".to_string());
            game_args.push(parsed.display_address.clone());
        } else {
            game_args.push("--server".to_string());
            game_args.push(parsed.host.clone());
            if parsed.explicit_port {
                game_args.push("--port".to_string());
                game_args.push(parsed.port.to_string());
            }
        }
        direct_join_note = format!(" · Entrando directo a {}", parsed.display_address);
    }

    let mut all_args = Vec::with_capacity(jvm_args.len() + 1 + game_args.len());
    all_args.extend(jvm_args);
    all_args.push(main_class);
    all_args.extend(game_args);

    let mut cmd = AsyncCommand::new(&java_bin);
    cmd.args(&all_args)
        .current_dir(&instance_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(target_os = "windows")]
    {
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("No se pudo ejecutar Java ('{java_bin}'): {e}"))?;

    let stdout = match child.stdout.take() {
        Some(s) => s,
        None => {
            let _ = child.kill().await;
            return Err("No se pudo capturar la salida estándar (stdout) de Minecraft.".to_string());
        }
    };
    let stderr = match child.stderr.take() {
        Some(s) => s,
        None => {
            let _ = child.kill().await;
            return Err("No se pudo capturar la salida de error (stderr) de Minecraft.".to_string());
        }
    };

    let _ = instances::touch_instance_last_played(app, valid_id).await;

    // Rich Presence de Discord: la tarjeta aparece mientras el juego está en ejecución
    let discord = app.state::<DiscordState>().inner().clone();
    let presence_started_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    discord
        .start_playing(
            valid_id,
            &instance.name,
            &instance.version,
            instance.loader.as_str(),
            presence_started_ms,
        )
        .await;

    let (kill_tx, kill_rx) = oneshot::channel::<()>();
    if let Ok(mut guard) = kill_slot.lock() {
        *guard = Some(kill_tx);
    }

    let secrets: Arc<Vec<String>> = Arc::new(if access_token != "0" {
        vec![access_token]
    } else {
        Vec::new()
    });
    let collected_logs: Arc<StdMutex<Vec<String>>> = Arc::new(StdMutex::new(Vec::new()));

    let profile_note = instance
        .performance_profile
        .map(|p| format!(" · Perfil {}", p.label()))
        .unwrap_or_default();
    let skin_note = if skin_pack_active {
        " · Skin local activa"
    } else {
        ""
    };

    // Emitir mensaje inicial seguro (sin exponer credenciales ni línea de comando con token)
    let _ = app.emit(
        "game-log",
        GameLogEvent {
            instance_id: valid_id.to_string(),
            level: "INFO".to_string(),
            line: format!(
                "Iniciando {} ({} · {}) con Java {}, {} MB RAM (límite seguro {} MB){profile_note}{skin_note}{direct_join_note}...",
                instance.name,
                instance.version,
                instance.loader.as_str(),
                detected_java,
                effective_ram,
                hardware_ram.max_safe_mb
            ),
        },
    );

    // Lectura asíncrona no bloqueante de stdout y stderr (sin hilos OS adicionales)
    let app_stdout = app.clone();
    let id_stdout = valid_id.to_string();
    let logs_stdout = collected_logs.clone();
    let secrets_stdout = secrets.clone();
    let stdout_task = tokio::spawn(async move {
        let mut lines = BufReader::new(stdout).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            let safe_line = redact_sensitive_log(&line, &secrets_stdout);
            let level = if safe_line.contains("/ERROR")
                || safe_line.contains("Exception")
                || safe_line.contains("FATAL")
            {
                "ERROR"
            } else if safe_line.contains("/WARN") {
                "WARN"
            } else {
                "INFO"
            };
            push_log_bounded(&logs_stdout, safe_line.clone());
            let _ = app_stdout.emit(
                "game-log",
                GameLogEvent {
                    instance_id: id_stdout.clone(),
                    level: level.to_string(),
                    line: safe_line,
                },
            );
        }
    });

    let app_stderr = app.clone();
    let id_stderr = valid_id.to_string();
    let logs_stderr = collected_logs.clone();
    let secrets_stderr = secrets.clone();
    let stderr_task = tokio::spawn(async move {
        let mut lines = BufReader::new(stderr).lines();
        while let Ok(Some(line)) = lines.next_line().await {
            let safe_line = redact_sensitive_log(&line, &secrets_stderr);
            push_log_bounded(&logs_stderr, safe_line.clone());
            let _ = app_stderr.emit(
                "game-log",
                GameLogEvent {
                    instance_id: id_stderr.clone(),
                    level: "ERROR".to_string(),
                    line: safe_line,
                },
            );
        }
    });

    let running_map = state.running.clone();
    let app_wait = app.clone();
    let id_wait = valid_id.to_string();
    let discord_wait = app.state::<DiscordState>().inner().clone();
    let started_at = Instant::now();

    tokio::spawn(async move {
        let exit_code = tokio::select! {
            wait_res = child.wait() => {
                wait_res.ok().and_then(|s| s.code()).unwrap_or(-1)
            }
            _ = kill_rx => {
                let _ = child.kill().await;
                let _ = child.wait().await;
                -1
            }
        };

        // Retirar la actividad de Discord en cuanto termina el proceso
        discord_wait.clear_playing(&id_wait).await;

        // Esperar un máximo de 1.5s para drenar líneas finales; abortar si un subproceso heredó pipes
        let stdout_abort = stdout_task.abort_handle();
        let stderr_abort = stderr_task.abort_handle();
        if tokio::time::timeout(Duration::from_millis(1500), async {
            let _ = stdout_task.await;
            let _ = stderr_task.await;
        })
        .await
        .is_err()
        {
            stdout_abort.abort();
            stderr_abort.abort();
        }

        {
            let mut running = running_map.lock().await;
            running.remove(&id_wait);
        }

        if exit_code != 0 {
            let snapshot = collected_logs
                .lock()
                .map(|g| g.clone())
                .unwrap_or_default();
            if let Some(diag) = analyze_crash_logs(&id_wait, &snapshot) {
                let _ = app_wait.emit("game-crash", diag);
            }
        }

        let _ = app_wait.emit(
            "game-exit",
            GameExitEvent {
                instance_id: id_wait,
                exit_code,
                duration_seconds: started_at.elapsed().as_secs(),
            },
        );
    });

    Ok(())
}

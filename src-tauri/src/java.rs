use std::collections::HashSet;
use std::fs as std_fs;
use std::io::{self, Read};
use std::path::{Component, Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::OnceLock;

use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager};
use tokio::fs::{self, File};
use tokio::io::AsyncWriteExt;
use tokio::sync::Mutex;
use uuid::Uuid;

use crate::security::{
    hardened_http_client, is_valid_hex, send_with_retry, validate_https_url, ALLOWED_JAVA_HOSTS,
};

const MAX_JRE_ARCHIVE_BYTES: u64 = 250 * 1024 * 1024; // 250 MB
const MAX_JRE_EXTRACTED_BYTES: u64 = 1024 * 1024 * 1024; // 1 GB
const MAX_JRE_ENTRIES: usize = 12_000;

static JAVA_INSTALL_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

/// Valida que una ruta personalizada de Java no contenga caracteres de control
/// y apunte estrictamente a un binario `java` / `java.exe` / `javaw.exe` (evita ejecución arbitraria).
pub fn validate_java_binary_path(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.len() > 512
        || trimmed.contains('\0')
        || trimmed.contains('\n')
        || trimmed.contains('\r')
    {
        return Err("La ruta de Java contiene caracteres inválidos.".to_string());
    }
    let fname = Path::new(trimmed)
        .file_name()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    let allowed = if cfg!(target_os = "windows") {
        matches!(fname.as_str(), "java.exe" | "javaw.exe" | "java")
    } else {
        fname == "java"
    };
    if !allowed {
        return Err(
            "La ruta configurada debe apuntar a un ejecutable oficial de Java ('java' o 'javaw')."
                .to_string(),
        );
    }
    Ok(trimmed.to_string())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedJava {
    pub path: String,
    pub major_version: u32,
    pub managed: bool,
    pub label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JavaStatusReport {
    pub has_any_java: bool,
    pub has_java_8: bool,
    pub has_java_17: bool,
    pub has_java_21: bool,
    pub has_java_25: bool,
    pub recommended_missing_major: Option<u32>,
    pub installations: Vec<DetectedJava>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JavaInstallProgressEvent {
    pub major_version: u32,
    pub status: String,
    pub phase: String,
    pub percent: u8,
    pub java_path: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Deserialize)]
struct AdoptiumAsset {
    #[serde(default)]
    release_name: String,
    binary: Option<AdoptiumBinary>,
}

#[derive(Debug, Deserialize)]
struct AdoptiumBinary {
    package: Option<AdoptiumPackage>,
}

#[derive(Debug, Deserialize)]
struct AdoptiumPackage {
    link: String,
    name: String,
    #[serde(default)]
    checksum: String,
    #[serde(default)]
    size: u64,
}

fn java_executable_name() -> &'static str {
    if cfg!(target_os = "windows") {
        "java.exe"
    } else {
        "java"
    }
}

pub fn runtimes_root(app: &AppHandle) -> Result<PathBuf, String> {
    let base = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("No se pudo resolver app_data_dir: {e}"))?;
    Ok(base.join("runtimes"))
}

/// Lee la versión principal de Java directamente del archivo `<java_home>/release` sin lanzar
/// ningún subproceso (`java.exe` / `conhost.exe`). Instantáneo y sin consumo de memoria.
fn read_major_from_release_file(java_bin: &str) -> Option<u32> {
    let bin_path = Path::new(java_bin);
    let bin_dir = bin_path.parent()?;
    let home_dir = bin_dir.parent()?;
    let release_file = home_dir.join("release");
    let content = std_fs::read_to_string(release_file).ok()?;
    for line in content.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("JAVA_VERSION=") {
            let unquoted = rest.trim().trim_matches('"').trim_matches('\'');
            let major_part = if let Some(after_one) = unquoted.strip_prefix("1.") {
                after_one.split('.').next().unwrap_or("")
            } else {
                unquoted.split(['.', '_', '+', '-']).next().unwrap_or("")
            };
            if let Ok(major) = major_part.parse::<u32>() {
                return Some(major);
            }
        }
    }
    None
}

pub fn probe_java_major_sync(java_bin: &str) -> Result<u32, String> {
    // 1. Vía rápida sin crear procesos: leer `<java_home>/release`
    if let Some(major) = read_major_from_release_file(java_bin) {
        return Ok(major);
    }

    // 2. Respaldo: ejecutar `java -version` solo si no existe el archivo `release`
    let mut cmd = Command::new(java_bin);
    cmd.args(["-XshowSettings:properties", "-version"])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }

    let output = cmd.output().map_err(|e| {
        format!(
            "No se encontró Java ('{java_bin}'). Instala Java o indica su ruta en Ajustes: {e}"
        )
    })?;

    let combined = format!(
        "{}\n{}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );

    for line in combined.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("java.specification.version") {
            if let Some((_, val)) = rest.split_once('=') {
                let clean = val.trim();
                let major_str = clean.strip_prefix("1.").unwrap_or(clean);
                if let Ok(major) = major_str.parse::<u32>() {
                    return Ok(major);
                }
            }
        }
    }

    Err("No se pudo detectar la versión de Java instalada.".to_string())
}

pub async fn probe_java_major(java_bin: &str) -> Result<u32, String> {
    let owned = java_bin.to_string();
    tokio::task::spawn_blocking(move || probe_java_major_sync(&owned))
        .await
        .map_err(|e| format!("Error comprobando Java: {e}"))?
}

fn find_java_bin_in_dir(root: &Path, depth: usize) -> Option<PathBuf> {
    if depth > 2 || !root.is_dir() {
        return None;
    }
    let bin_name = java_executable_name();
    let direct = root.join("bin").join(bin_name);
    if direct.is_file() {
        return Some(direct);
    }
    let mac_home = root.join("Contents").join("Home").join("bin").join(bin_name);
    if mac_home.is_file() {
        return Some(mac_home);
    }

    if depth >= 2 {
        return None;
    }

    let entries = std_fs::read_dir(root).ok()?;
    for entry in entries.flatten() {
        let p = entry.path();
        if p.is_dir() {
            if let Some(found) = find_java_bin_in_dir(&p, depth + 1) {
                return Some(found);
            }
        }
    }
    None
}

fn collect_candidate_javas(runtimes_dir: &Path) -> Vec<(String, bool)> {
    let mut candidates: Vec<(String, bool)> = Vec::new();
    let bin_name = java_executable_name();

    // 1. Runtimes administrados por Orbyn (prioridad máxima)
    for major in [25u32, 21, 17, 8] {
        let managed_dir = runtimes_dir.join(format!("java-{major}"));
        if let Some(bin) = find_java_bin_in_dir(&managed_dir, 0) {
            candidates.push((bin.to_string_lossy().to_string(), true));
        }
    }

    // 2. JAVA_HOME del sistema
    if let Ok(java_home) = std::env::var("JAVA_HOME") {
        let home_bin = Path::new(&java_home).join("bin").join(bin_name);
        if home_bin.is_file() {
            candidates.push((home_bin.to_string_lossy().to_string(), false));
        }
    }

    // 3. Directorios estándar por sistema operativo (solo 1 nivel para evitar escaneos masivos)
    #[cfg(target_os = "windows")]
    {
        let bases = [
            r"C:\Program Files\Eclipse Adoptium",
            r"C:\Program Files\Java",
            r"C:\Program Files\Microsoft",
            r"C:\Program Files\Zulu",
            r"C:\Program Files\BellSoft",
            r"C:\Program Files\Amazon Corretto",
        ];
        for base in bases {
            let dir = Path::new(base);
            if let Ok(entries) = std_fs::read_dir(dir) {
                for entry in entries.flatten() {
                    let sub = entry.path();
                    if !sub.is_dir() {
                        continue;
                    }
                    if base.ends_with("Microsoft") {
                        let lower = entry.file_name().to_string_lossy().to_ascii_lowercase();
                        if !lower.starts_with("jdk") && !lower.starts_with("jre") {
                            continue;
                        }
                    }
                    let direct = sub.join("bin").join(bin_name);
                    if direct.is_file() {
                        candidates.push((direct.to_string_lossy().to_string(), false));
                    }
                }
            }
        }
    }

    #[cfg(target_os = "macos")]
    {
        let bases = [
            "/Library/Java/JavaVirtualMachines",
            "/opt/homebrew/opt",
            "/usr/local/opt",
        ];
        for base in bases {
            let dir = Path::new(base);
            if let Ok(entries) = std_fs::read_dir(dir) {
                for entry in entries.flatten() {
                    let sub = entry.path();
                    if sub.is_dir() {
                        if let Some(bin) = find_java_bin_in_dir(&sub, 1) {
                            candidates.push((bin.to_string_lossy().to_string(), false));
                        }
                    }
                }
            }
        }
    }

    #[cfg(target_os = "linux")]
    {
        let bases = ["/usr/lib/jvm", "/usr/lib64/jvm"];
        for base in bases {
            let dir = Path::new(base);
            if let Ok(entries) = std_fs::read_dir(dir) {
                for entry in entries.flatten() {
                    let sub = entry.path();
                    if sub.is_dir() {
                        let direct = sub.join("bin").join(bin_name);
                        if direct.is_file() {
                            candidates.push((direct.to_string_lossy().to_string(), false));
                        }
                    }
                }
            }
        }
        if Path::new("/usr/bin/java").is_file() {
            candidates.push(("/usr/bin/java".to_string(), false));
        }
    }

    // 4. Fallback al PATH solo si aún no encontramos nada en disco
    if candidates.is_empty() {
        candidates.push((bin_name.to_string(), false));
    }

    candidates
}

pub async fn detect_java_report(app: &AppHandle) -> Result<JavaStatusReport, String> {
    let runtimes_dir = runtimes_root(app)?;
    tokio::task::spawn_blocking(move || {
        let raw_candidates = collect_candidate_javas(&runtimes_dir);
        let mut seen: HashSet<String> = HashSet::new();
        let mut installations: Vec<DetectedJava> = Vec::new();

        for (candidate, managed) in raw_candidates {
            let canonical_key = std_fs::canonicalize(&candidate)
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_else(|_| candidate.clone());
            if !seen.insert(canonical_key) {
                continue;
            }
            if let Ok(major) = probe_java_major_sync(&candidate) {
                let label = if managed {
                    format!("Java {major} (Orbyn Temurin)")
                } else {
                    format!("Java {major} (Sistema)")
                };
                installations.push(DetectedJava {
                    path: candidate,
                    major_version: major,
                    managed,
                    label,
                });
            }
        }

        // Ordenar: versiones más recientes primero y administradas por Orbyn primero
        installations.sort_by(|a, b| {
            b.major_version
                .cmp(&a.major_version)
                .then_with(|| b.managed.cmp(&a.managed))
        });

        let has_any_java = !installations.is_empty();
        let has_java_8 = installations.iter().any(|j| j.major_version == 8);
        let has_java_17 = installations.iter().any(|j| j.major_version == 17);
        let has_java_21 = installations.iter().any(|j| j.major_version == 21);
        let has_java_25 = installations.iter().any(|j| j.major_version >= 25);

        let recommended_missing_major = if !has_java_21 { Some(21) } else { None };

        JavaStatusReport {
            has_any_java,
            has_java_8,
            has_java_17,
            has_java_21,
            has_java_25,
            recommended_missing_major,
            installations,
        }
    })
    .await
    .map_err(|e| format!("Error escaneando instalaciones de Java: {e}"))
}

/// Normaliza `javaVersion.majorVersion` del perfil oficial de Mojang al runtime LTS
/// que Orbyn gestiona e instala automáticamente (8, 17, 21 o 25).
pub fn canonical_java_major(required_major: u32) -> u32 {
    if required_major <= 8 {
        8
    } else if required_major <= 17 {
        17
    } else if required_major <= 21 {
        21
    } else {
        25
    }
}

/// Verifica compatibilidad estricta por era de Java para evitar crashes en Minecraft/mods
/// (ej. MC <= 1.16.5 requiere Java 8, MC 1.17–1.20.4 requiere Java 17, MC 1.20.5–1.21 requiere Java 21, MC 26+ requiere Java 25).
pub fn is_java_major_compatible(detected: u32, required_major: u32) -> bool {
    let target = canonical_java_major(required_major);
    match target {
        8 => detected == 8,
        17 => detected == 17 || (required_major == 16 && detected == 16),
        21 => detected == 21,
        25 => detected >= 25,
        _ => detected == target,
    }
}

/// Instala (si aún no existe) el runtime gestionado de Eclipse Temurin correspondiente a `major_version`
/// serializando instalaciones concurrentes para evitar descargas duplicadas.
pub async fn ensure_managed_java(
    app: &AppHandle,
    major_version: u32,
) -> Result<DetectedJava, String> {
    let target = canonical_java_major(major_version);
    let _install_guard = JAVA_INSTALL_LOCK
        .get_or_init(|| Mutex::new(()))
        .lock()
        .await;

    // Re-comprobar dentro del lock por si otra tarea terminó de instalarlo justo antes
    if let Ok(runtimes_dir) = runtimes_root(app) {
        let managed_dir = runtimes_dir.join(format!("java-{target}"));
        let dir_scan = managed_dir.clone();
        if let Ok(Some(bin)) =
            tokio::task::spawn_blocking(move || find_java_bin_in_dir(&dir_scan, 0)).await
        {
            let bin_str = bin.to_string_lossy().to_string();
            if let Ok(major) = probe_java_major(&bin_str).await {
                if is_java_major_compatible(major, target) {
                    return Ok(DetectedJava {
                        path: bin_str,
                        major_version: major,
                        managed: true,
                        label: format!("Java {major} (Orbyn Temurin)"),
                    });
                }
            }
        }
    }

    let outcome = install_managed_java_inner(app, target).await;
    if let Err(ref msg) = outcome {
        emit_java_progress(app, target, "error", msg, 0, None, Some(msg.clone()));
    }
    outcome
}

/// Resuelve el mejor ejecutable Java estrictamente compatible con `required_major`.
/// 1) Ruta personalizada de la instancia (si se especificó explícitamente).
/// 2) Ruta global de Ajustes (solo si es compatible con la era de Java requerida).
/// 3) Runtime gestionado por Orbyn o del sistema estrictamente compatible.
/// 4) Si falta la versión exacta requerida (8, 17, 21 o 25), la descarga e instala automáticamente.
pub async fn resolve_best_java(
    app: &AppHandle,
    instance_java: Option<&str>,
    settings_java: Option<&str>,
    required_major: u32,
) -> Result<(String, u32), String> {
    let target_major = canonical_java_major(required_major);

    if let Some(raw_inst) = instance_java.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        let path = validate_java_binary_path(raw_inst)?;
        let detected = probe_java_major(&path).await.map_err(|_| {
            format!(
                "[JAVA_REQUIRED:{target_major}] No se pudo ejecutar Java en «{path}». Limpia la ruta personalizada de la instancia o instala Java {target_major}."
            )
        })?;
        if !is_java_major_compatible(detected, required_major) {
            return Err(format!(
                "[JAVA_REQUIRED:{target_major}] Esta versión de Minecraft requiere Java {target_major}, pero la instancia tiene configurado Java {detected}. Deja la ruta vacía para usar Java {target_major} automáticamente."
            ));
        }
        return Ok((path, detected));
    }

    if let Some(raw_global) = settings_java.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        if let Ok(path) = validate_java_binary_path(raw_global) {
            if let Ok(detected) = probe_java_major(&path).await {
                if is_java_major_compatible(detected, required_major) {
                    return Ok((path, detected));
                }
            }
        }
    }

    let report = detect_java_report(app).await?;

    // Priorizar siempre un runtime gestionado por Orbyn compatible, luego uno del sistema compatible
    if let Some(managed_exact) = report
        .installations
        .iter()
        .find(|j| j.managed && is_java_major_compatible(j.major_version, required_major))
    {
        return Ok((managed_exact.path.clone(), managed_exact.major_version));
    }
    if let Some(compat) = report
        .installations
        .iter()
        .find(|j| is_java_major_compatible(j.major_version, required_major))
    {
        return Ok((compat.path.clone(), compat.major_version));
    }

    // Descarga e instalación automática de la versión exacta que necesita Minecraft (8, 17, 21 o 25)
    match ensure_managed_java(app, target_major).await {
        Ok(installed) => Ok((installed.path, installed.major_version)),
        Err(err) => Err(format!(
            "[JAVA_REQUIRED:{target_major}] Esta versión de Minecraft requiere Java {target_major} y no se pudo descargar automáticamente: {err}"
        )),
    }
}

/// Resuelve cualquier Java disponible (respaldo si no se conoce `required_major`).
pub async fn resolve_any_java(app: &AppHandle, custom_java: Option<&str>) -> Result<String, String> {
    if let Some(raw_path) = custom_java.map(|s| s.trim()).filter(|s| !s.is_empty()) {
        return validate_java_binary_path(raw_path);
    }
    let report = detect_java_report(app).await?;
    if let Some(best) = report.installations.first() {
        return Ok(best.path.clone());
    }
    match ensure_managed_java(app, 21).await {
        Ok(installed) => Ok(installed.path),
        Err(err) => Err(format!(
            "[JAVA_REQUIRED:21] No se encontró Java instalado para configurar el cargador de mods: {err}"
        )),
    }
}

fn emit_java_progress(
    app: &AppHandle,
    major_version: u32,
    status: &str,
    phase: &str,
    percent: u8,
    java_path: Option<String>,
    error: Option<String>,
) {
    let _ = app.emit(
        "java-install-progress",
        JavaInstallProgressEvent {
            major_version,
            status: status.to_string(),
            phase: phase.to_string(),
            percent: percent.min(100),
            java_path,
            error,
        },
    );
}

fn adoptium_os() -> &'static str {
    if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "macos") {
        "mac"
    } else {
        "linux"
    }
}

fn adoptium_arch() -> &'static str {
    if cfg!(target_arch = "aarch64") {
        "aarch64"
    } else {
        "x64"
    }
}

fn is_safe_archive_path(path: &Path) -> bool {
    if path.is_absolute() {
        return false;
    }
    for comp in path.components() {
        if matches!(
            comp,
            Component::ParentDir | Component::RootDir | Component::Prefix(_)
        ) {
            return false;
        }
    }
    true
}

fn extract_zip_archive(archive_path: &Path, dest_dir: &Path) -> Result<(), String> {
    let file = std_fs::File::open(archive_path)
        .map_err(|e| format!("No se pudo abrir el archivo ZIP de Java: {e}"))?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|e| format!("Archivo ZIP de Java inválido: {e}"))?;
    if archive.len() > MAX_JRE_ENTRIES {
        return Err("El paquete ZIP de Java excede el límite máximo de archivos.".to_string());
    }

    let mut total_extracted: u64 = 0;
    let mut buf = [0u8; 32768];

    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("Error leyendo entrada del ZIP de Java: {e}"))?;
        let Some(rel) = entry.enclosed_name().map(|p| p.to_path_buf()) else {
            continue;
        };
        if !is_safe_archive_path(&rel) {
            continue;
        }
        let target = dest_dir.join(&rel);
        if entry.is_dir() {
            std_fs::create_dir_all(&target)
                .map_err(|e| format!("No se pudo crear directorio de Java: {e}"))?;
        } else {
            if let Some(parent) = target.parent() {
                std_fs::create_dir_all(parent)
                    .map_err(|e| format!("No se pudo crear carpeta padre de Java: {e}"))?;
            }
            let mut out = std_fs::File::create(&target)
                .map_err(|e| format!("No se pudo escribir archivo de Java: {e}"))?;
            loop {
                let n = entry
                    .read(&mut buf)
                    .map_err(|e| format!("Error extrayendo archivo de Java: {e}"))?;
                if n == 0 {
                    break;
                }
                total_extracted += n as u64;
                if total_extracted > MAX_JRE_EXTRACTED_BYTES {
                    return Err(
                        "Extracción de Java abortada: se superó el límite de tamaño (1 GB)."
                            .to_string(),
                    );
                }
                io::Write::write_all(&mut out, &buf[..n])
                    .map_err(|e| format!("Error escribiendo archivo de Java: {e}"))?;
            }
        }
    }
    Ok(())
}

fn extract_targz_archive(archive_path: &Path, dest_dir: &Path) -> Result<(), String> {
    let file = std_fs::File::open(archive_path)
        .map_err(|e| format!("No se pudo abrir el archivo tar.gz de Java: {e}"))?;
    let gz = flate2::read::GzDecoder::new(file);
    let mut archive = tar::Archive::new(gz);

    let entries = archive
        .entries()
        .map_err(|e| format!("No se pudieron leer las entradas tar.gz de Java: {e}"))?;

    let mut entry_count: usize = 0;
    let mut total_extracted: u64 = 0;
    let mut buf = [0u8; 32768];

    for entry_res in entries {
        entry_count += 1;
        if entry_count > MAX_JRE_ENTRIES {
            return Err("El paquete tar.gz de Java excede el límite máximo de archivos.".to_string());
        }
        let mut entry = entry_res.map_err(|e| format!("Entrada tar.gz inválida: {e}"))?;
        let rel = entry
            .path()
            .map_err(|e| format!("Ruta tar.gz inválida: {e}"))?
            .into_owned();
        if !is_safe_archive_path(&rel) {
            continue;
        }
        let entry_type = entry.header().entry_type();
        let target = dest_dir.join(&rel);

        if entry_type.is_dir() {
            std_fs::create_dir_all(&target)
                .map_err(|e| format!("No se pudo crear directorio de Java: {e}"))?;
        } else if entry_type.is_file() {
            if let Some(parent) = target.parent() {
                std_fs::create_dir_all(parent)
                    .map_err(|e| format!("No se pudo crear carpeta padre de Java: {e}"))?;
            }
            let mut out = std_fs::File::create(&target)
                .map_err(|e| format!("No se pudo crear archivo de Java: {e}"))?;
            loop {
                let n = entry
                    .read(&mut buf)
                    .map_err(|e| format!("Error leyendo archivo tar.gz: {e}"))?;
                if n == 0 {
                    break;
                }
                total_extracted += n as u64;
                if total_extracted > MAX_JRE_EXTRACTED_BYTES {
                    return Err(
                        "Extracción de Java abortada: se superó el límite de tamaño (1 GB)."
                            .to_string(),
                    );
                }
                io::Write::write_all(&mut out, &buf[..n])
                    .map_err(|e| format!("Error escribiendo archivo de Java: {e}"))?;
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if let Ok(mode) = entry.header().mode() {
                    let _ = std_fs::set_permissions(&target, std_fs::Permissions::from_mode(mode));
                }
            }
        }
    }

    Ok(())
}

#[tauri::command]
pub async fn detect_java_installations(app: AppHandle) -> Result<JavaStatusReport, String> {
    detect_java_report(&app).await
}

#[tauri::command]
pub async fn install_managed_java(
    app: AppHandle,
    major_version: u32,
) -> Result<DetectedJava, String> {
    if !matches!(major_version, 8 | 17 | 21 | 25) {
        return Err("Solo se admite instalación automática de Java 8, 17, 21 o 25.".to_string());
    }

    let _install_guard = JAVA_INSTALL_LOCK
        .get_or_init(|| Mutex::new(()))
        .try_lock()
        .map_err(|_| "Ya hay una instalación de Java en curso. Espera a que finalice.".to_string())?;

    let outcome = install_managed_java_inner(&app, major_version).await;
    if let Err(ref msg) = outcome {
        emit_java_progress(&app, major_version, "error", msg, 0, None, Some(msg.clone()));
    }
    outcome
}

async fn install_managed_java_inner(
    app: &AppHandle,
    major_version: u32,
) -> Result<DetectedJava, String> {
    emit_java_progress(
        app,
        major_version,
        "installing",
        &format!("Consultando Eclipse Temurin Java {major_version}..."),
        5,
        None,
        None,
    );

    let os = adoptium_os();
    // Adoptium no publica Java 8 ARM64 para macOS; en Apple Silicon usa x64 vía Rosetta 2
    let arch = if os == "mac" && adoptium_arch() == "aarch64" && major_version == 8 {
        "x64"
    } else {
        adoptium_arch()
    };
    let client = hardened_http_client(180)?;

    let mut pkg_opt: Option<(String, AdoptiumPackage)> = None;
    for image_type in ["jre", "jdk"] {
        let api_url = format!(
            "https://api.adoptium.net/v3/assets/latest/{major_version}/hotspot?architecture={arch}&image_type={image_type}&os={os}&vendor=eclipse"
        );
        validate_https_url(&api_url, ALLOWED_JAVA_HOSTS)?;
        let resp = send_with_retry(|| {
            client
                .get(&api_url)
                .header("Accept", "application/json")
                .send()
        })
        .await
        .map_err(|e| format!("Error consultando Adoptium API: {e}"))?;
        if !resp.status().is_success() {
            continue;
        }
        let assets: Vec<AdoptiumAsset> = resp
            .json()
            .await
            .map_err(|e| format!("Respuesta de Adoptium inválida: {e}"))?;
        if let Some(asset) = assets.into_iter().next() {
            if let Some(pkg) = asset.binary.and_then(|b| b.package) {
                pkg_opt = Some((asset.release_name, pkg));
                break;
            }
        }
    }

    let (release_name, pkg) = pkg_opt.ok_or_else(|| {
        format!("No se encontró paquete oficial de Java {major_version} para {os}/{arch}.")
    })?;

    let expected_sha256 = pkg.checksum.trim().to_string();
    if !is_valid_hex(&expected_sha256, 64) {
        return Err(
            "Adoptium no proporcionó un checksum SHA-256 válido. Descarga rechazada por seguridad."
                .to_string(),
        );
    }

    emit_java_progress(
        app,
        major_version,
        "installing",
        &format!("Descargando {release_name}..."),
        12,
        None,
        None,
    );

    let runtimes_dir = runtimes_root(app)?;
    fs::create_dir_all(&runtimes_dir)
        .await
        .map_err(|e| format!("No se pudo crear carpeta de runtimes: {e}"))?;

    let tmp_archive = runtimes_dir.join(format!("temurin-{major_version}-{}.pkg", Uuid::new_v4()));
    let staging_dir = runtimes_dir.join(format!("java-{major_version}.staging-{}", Uuid::new_v4()));

    let work: Result<DetectedJava, String> = async {
        // Seguir redirecciones de GitHub Releases validando cada salto contra ALLOWED_JAVA_HOSTS
        let mut current_url = pkg.link.clone();
        let mut final_resp = None;
        for _ in 0..5 {
            validate_https_url(&current_url, ALLOWED_JAVA_HOSTS)?;
            let url_step = current_url.clone();
            let resp = send_with_retry(|| client.get(&url_step).send())
                .await
                .map_err(|e| format!("Error descargando Java {major_version}: {e}"))?;
            if resp.status().is_redirection() {
                let loc = resp
                    .headers()
                    .get("location")
                    .and_then(|v| v.to_str().ok())
                    .ok_or("Redirección sin destino descargando Java.")?;
                current_url = loc.to_string();
                continue;
            }
            if !resp.status().is_success() {
                return Err(format!(
                    "El servidor devolvió HTTP {} al descargar Java {major_version}.",
                    resp.status()
                ));
            }
            final_resp = Some(resp);
            break;
        }

        let resp = final_resp.ok_or("Demasiadas redirecciones descargando Java.")?;
        let total_size = resp.content_length().unwrap_or(pkg.size).max(1);
        if total_size > MAX_JRE_ARCHIVE_BYTES {
            return Err("El archivo de Java supera el tamaño máximo permitido (250 MB).".to_string());
        }

        let mut out_file = File::create(&tmp_archive)
            .await
            .map_err(|e| format!("No se pudo crear archivo temporal de Java: {e}"))?;
        let mut hasher = Sha256::new();
        let mut downloaded: u64 = 0;
        let mut last_pct: u8 = 12;
        let mut stream = resp.bytes_stream();

        while let Some(chunk_res) = stream.next().await {
            let chunk = chunk_res.map_err(|e| format!("Error de red descargando Java: {e}"))?;
            downloaded += chunk.len() as u64;
            if downloaded > MAX_JRE_ARCHIVE_BYTES {
                return Err("La descarga de Java superó los 250 MB.".to_string());
            }
            hasher.update(&chunk);
            out_file
                .write_all(&chunk)
                .await
                .map_err(|e| format!("Error escribiendo Java en disco: {e}"))?;

            let pct = 12 + ((downloaded.saturating_mul(68)) / total_size).min(68) as u8;
            if pct >= last_pct + 2 {
                last_pct = pct;
                let mb_done = downloaded as f64 / (1024.0 * 1024.0);
                let mb_total = total_size as f64 / (1024.0 * 1024.0);
                emit_java_progress(
                    app,
                    major_version,
                    "installing",
                    &format!("Descargando Java {major_version} ({mb_done:.1} / {mb_total:.1} MB)"),
                    pct,
                    None,
                    None,
                );
            }
        }

        out_file
            .flush()
            .await
            .map_err(|e| format!("Error guardando descarga de Java: {e}"))?;
        drop(out_file);

        // Verificación SHA-256 obligatoria contra checksum oficial de Adoptium
        let actual_sha256 = hex::encode(hasher.finalize());
        if !actual_sha256.eq_ignore_ascii_case(&expected_sha256) {
            return Err(
                "El hash SHA-256 de Java no coincide. Descarga cancelada por seguridad."
                    .to_string(),
            );
        }

        emit_java_progress(
            app,
            major_version,
            "installing",
            &format!("Extrayendo Java {major_version} en Orbyn..."),
            84,
            None,
            None,
        );

        fs::create_dir_all(&staging_dir)
            .await
            .map_err(|e| format!("No se pudo preparar carpeta temporal de Java: {e}"))?;

        let is_zip = pkg.name.to_ascii_lowercase().ends_with(".zip");
        let archive_clone = tmp_archive.clone();
        let staging_clone = staging_dir.clone();

        tokio::task::spawn_blocking(move || {
            if is_zip {
                extract_zip_archive(&archive_clone, &staging_clone)
            } else {
                extract_targz_archive(&archive_clone, &staging_clone)
            }
        })
        .await
        .map_err(|e| format!("Error extrayendo Java: {e}"))??;

        let staging_scan = staging_dir.clone();
        let _staged_bin = tokio::task::spawn_blocking(move || find_java_bin_in_dir(&staging_scan, 0))
            .await
            .map_err(|e| format!("Error buscando ejecutable de Java: {e}"))?
            .ok_or_else(|| {
                format!(
                    "Se extrajo Java {major_version}, pero no se encontró el ejecutable bin/java."
                )
            })?;

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = std_fs::set_permissions(&_staged_bin, std_fs::Permissions::from_mode(0o755));
        }

        // Reemplazar la carpeta final solo después de validar la extracción completa
        let target_dir = runtimes_dir.join(format!("java-{major_version}"));
        if fs::try_exists(&target_dir).await.unwrap_or(false) {
            fs::remove_dir_all(&target_dir)
                .await
                .map_err(|e| format!("No se pudo reemplazar Java {major_version} anterior: {e}"))?;
        }
        fs::rename(&staging_dir, &target_dir)
            .await
            .map_err(|e| format!("No se pudo activar Java {major_version}: {e}"))?;

        let target_scan = target_dir.clone();
        let java_bin = tokio::task::spawn_blocking(move || find_java_bin_in_dir(&target_scan, 0))
            .await
            .map_err(|e| format!("Error ubicando Java activado: {e}"))?
            .ok_or_else(|| format!("No se encontró bin/java tras activar Java {major_version}."))?;

        let java_path_str = java_bin.to_string_lossy().to_string();
        let verified_major = probe_java_major(&java_path_str).await?;

        let result = DetectedJava {
            path: java_path_str.clone(),
            major_version: verified_major,
            managed: true,
            label: format!("Java {verified_major} (Orbyn Temurin)"),
        };

        emit_java_progress(
            app,
            major_version,
            "installed",
            &format!("Java {verified_major} instalado y listo para jugar"),
            100,
            Some(java_path_str),
            None,
        );

        Ok(result)
    }
    .await;

    let _ = fs::remove_file(&tmp_archive).await;
    if work.is_err() {
        let _ = fs::remove_dir_all(&staging_dir).await;
    }
    work
}

use std::collections::HashMap;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, OnceLock};
use std::time::Duration;

use futures_util::future::join_all;
use reqwest::Client;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::fs;
use tokio::process::Command as AsyncCommand;
use tokio::sync::{Mutex, Semaphore};

use crate::instances;
use crate::models::InstallProgressEvent;
use crate::security::{
    atomic_write_bytes, download_verified_sha1, fetch_bytes_limited, hardened_http_client,
    is_valid_hex, safe_relative_path, validate_https_url, ALLOWED_MINECRAFT_HOSTS,
};

static LOADER_INSTALLER_LOCK: OnceLock<Mutex<()>> = OnceLock::new();

const MOJANG_MANIFEST_URL: &str =
    "https://piston-meta.mojang.com/mc/game/version_manifest_v2.json";
const MAX_JSON_BYTES: usize = 16 * 1024 * 1024;
const MAX_ARTIFACT_BYTES: u64 = 1024 * 1024 * 1024; // 1 GB
const MAX_NATIVE_EXTRACT_BYTES: u64 = 256 * 1024 * 1024; // 256 MB
const MAX_NATIVE_ENTRIES: usize = 2000;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MinecraftVersionEntry {
    pub id: String,
    #[serde(rename = "type")]
    pub version_type: String,
    pub release_time: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LoaderVersionEntry {
    pub version: String,
    pub recommended: bool,
    pub latest: bool,
}

#[derive(Debug, Deserialize)]
struct VersionManifest {
    versions: Vec<ManifestVersion>,
}

#[derive(Debug, Deserialize)]
struct ManifestVersion {
    id: String,
    #[serde(rename = "type")]
    version_type: String,
    url: String,
    sha1: String,
    #[serde(rename = "releaseTime")]
    release_time: String,
}

#[derive(Debug, Clone)]
struct DownloadTask {
    url: String,
    dest: PathBuf,
    expected_sha1: String,
    label: String,
}

pub fn current_os_name() -> &'static str {
    if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "macos") {
        "osx"
    } else {
        "linux"
    }
}

pub fn current_arch_name() -> &'static str {
    if cfg!(target_arch = "x86_64") {
        "x86_64"
    } else if cfg!(target_arch = "aarch64") {
        "aarch64"
    } else if cfg!(target_arch = "x86") {
        "x86"
    } else {
        std::env::consts::ARCH
    }
}

pub fn check_rules(rules_val: Option<&Value>) -> bool {
    let Some(rules) = rules_val.and_then(|r| r.as_array()) else {
        return true;
    };
    let os_name = current_os_name();
    let arch_name = current_arch_name();
    let mut allowed = false;

    for rule in rules {
        if let Some(features) = rule.get("features").and_then(|f| f.as_object()) {
            // Ninguna característica opcional (demo, resolución personalizada, etc.) está activada
            if features.values().any(|v| v.as_bool() != Some(false)) {
                continue;
            }
        }
        if let Some(os_obj) = rule.get("os").and_then(|o| o.as_object()) {
            if let Some(target_os) = os_obj.get("name").and_then(|v| v.as_str()) {
                if target_os != os_name {
                    continue;
                }
            }
            if let Some(target_arch) = os_obj.get("arch").and_then(|v| v.as_str()) {
                let matches = match target_arch {
                    "x86" => arch_name == "x86",
                    "x86_64" | "amd64" => arch_name == "x86_64",
                    "arm64" | "aarch64" => arch_name == "aarch64",
                    other => other == arch_name,
                };
                if !matches {
                    continue;
                }
            }
        }
        let action = rule
            .get("action")
            .and_then(|a| a.as_str())
            .unwrap_or("disallow");
        allowed = action == "allow";
    }
    allowed
}

pub fn maven_coordinate_to_path(coordinate: &str) -> Result<String, String> {
    let (coord, ext) = match coordinate.split_once('@') {
        Some((c, e)) => (c, e),
        None => (coordinate, "jar"),
    };
    let parts: Vec<&str> = coord.split(':').collect();
    if parts.len() < 3 || parts.len() > 4 {
        return Err(format!("Coordenada Maven inválida: {coordinate}"));
    }
    let group = parts[0].replace('.', "/");
    let artifact = parts[1];
    let version = parts[2];
    let classifier = if parts.len() == 4 {
        format!("-{}", parts[3])
    } else {
        String::new()
    };
    let rel = format!("{group}/{artifact}/{version}/{artifact}-{version}{classifier}.{ext}");
    safe_relative_path(&rel)?;
    Ok(rel)
}

async fn fetch_json_verified<T: serde::de::DeserializeOwned>(
    client: &Client,
    url: &str,
) -> Result<T, String> {
    let bytes = fetch_bytes_limited(client, url, ALLOWED_MINECRAFT_HOSTS, MAX_JSON_BYTES).await?;
    serde_json::from_slice::<T>(&bytes).map_err(|e| format!("JSON remoto inválido ({url}): {e}"))
}

async fn fetch_maven_sha1(client: &Client, jar_url: &str) -> Result<String, String> {
    let sha_url = format!("{jar_url}.sha1");
    let bytes = fetch_bytes_limited(client, &sha_url, ALLOWED_MINECRAFT_HOSTS, 1024).await?;
    let text = String::from_utf8_lossy(&bytes);
    let token = text
        .split_whitespace()
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    if !is_valid_hex(&token, 40) {
        return Err(format!("Checksum SHA-1 Maven inválido para {jar_url}"));
    }
    Ok(token)
}

fn emit_progress(
    app: &AppHandle,
    instance_id: &str,
    status: &str,
    phase: &str,
    percent: u8,
    current_file: &str,
    error: Option<String>,
) {
    let _ = app.emit(
        "install-progress",
        InstallProgressEvent {
            instance_id: instance_id.to_string(),
            status: status.to_string(),
            phase: phase.to_string(),
            percent: percent.min(100),
            current_file: current_file.to_string(),
            error,
        },
    );
}

async fn run_download_batch(
    app: &AppHandle,
    client: &Client,
    instance_id: &str,
    phase: &str,
    base_percent: f32,
    weight_percent: f32,
    tasks: Vec<DownloadTask>,
) -> Result<(), String> {
    let total = tasks.len();
    if total == 0 {
        emit_progress(
            app,
            instance_id,
            "installing",
            phase,
            (base_percent + weight_percent).round() as u8,
            "",
            None,
        );
        return Ok(());
    }

    let semaphore = Arc::new(Semaphore::new(12));
    let completed = Arc::new(AtomicUsize::new(0));
    let mut handles = Vec::with_capacity(total);

    for task in tasks {
        let permit = semaphore
            .clone()
            .acquire_owned()
            .await
            .map_err(|e| format!("Error de concurrencia: {e}"))?;
        let client_clone = client.clone();
        let app_clone = app.clone();
        let completed_clone = completed.clone();
        let inst_id = instance_id.to_string();
        let phase_str = phase.to_string();

        handles.push(tokio::spawn(async move {
            let res = download_verified_sha1(
                &client_clone,
                &task.url,
                ALLOWED_MINECRAFT_HOSTS,
                &task.dest,
                &task.expected_sha1,
                MAX_ARTIFACT_BYTES,
                &task.label,
            )
            .await;

            let done = completed_clone.fetch_add(1, Ordering::SeqCst) + 1;
            let pct = (base_percent + (done as f32 / total as f32) * weight_percent)
                .clamp(0.0, 99.0)
                .round() as u8;

            if res.is_ok() {
                emit_progress(
                    &app_clone,
                    &inst_id,
                    "installing",
                    &phase_str,
                    pct,
                    &task.label,
                    None,
                );
            }

            drop(permit);
            res
        }));
    }

    for joined in join_all(handles).await {
        joined.map_err(|e| format!("Error interno en descarga paralela: {e}"))??;
    }

    Ok(())
}

fn extract_natives_safely(
    jar_path: &Path,
    natives_dir: &Path,
    excludes: &[String],
) -> Result<(), String> {
    std::fs::create_dir_all(natives_dir)
        .map_err(|e| format!("No se pudo crear directorio de nativos: {e}"))?;
    let file =
        std::fs::File::open(jar_path).map_err(|e| format!("No se pudo abrir nativo: {e}"))?;
    let mut archive =
        zip::ZipArchive::new(file).map_err(|e| format!("Archivo nativo corrupto: {e}"))?;

    if archive.len() > MAX_NATIVE_ENTRIES {
        return Err("El paquete de nativos supera el límite de archivos permitidos.".to_string());
    }

    let mut total_extracted: u64 = 0;

    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| format!("Error leyendo entrada de nativos: {e}"))?;
        let name = entry.name().to_string();
        if entry.is_dir()
            || name.starts_with("META-INF/")
            || excludes.iter().any(|prefix| name.starts_with(prefix))
        {
            continue;
        }
        if !(name.ends_with(".dll") || name.ends_with(".so") || name.ends_with(".dylib")) {
            continue;
        }

        // Proteger contra Zip Slip y Zip Bomb
        let rel = safe_relative_path(&name)?;
        let file_name = rel
            .file_name()
            .ok_or_else(|| "Nombre de archivo nativo inválido.".to_string())?;
        let out_path = natives_dir.join(file_name);

        let mut out_file = std::fs::File::create(&out_path)
            .map_err(|e| format!("No se pudo escribir nativo: {e}"))?;
        let mut buf = [0u8; 16384];
        loop {
            let n = entry
                .read(&mut buf)
                .map_err(|e| format!("Error extrayendo nativo: {e}"))?;
            if n == 0 {
                break;
            }
            total_extracted += n as u64;
            if total_extracted > MAX_NATIVE_EXTRACT_BYTES {
                return Err(
                    "Límite de extracción de nativos superado (protección zip-bomb).".to_string(),
                );
            }
            io::Write::write_all(&mut out_file, &buf[..n])
                .map_err(|e| format!("Error guardando nativo extraído: {e}"))?;
        }
    }

    Ok(())
}

async fn resolve_library_download_task(
    client: &Client,
    lib: &Value,
    libraries_dir: &Path,
) -> Result<Option<DownloadTask>, String> {
    if let Some(artifact) = lib
        .get("downloads")
        .and_then(|d| d.get("artifact"))
        .and_then(|a| a.as_object())
    {
        let url = artifact
            .get("url")
            .and_then(|v| v.as_str())
            .ok_or("Librería sin URL de descarga.")?;
        let path_str = match artifact.get("path").and_then(|v| v.as_str()) {
            Some(p) => {
                safe_relative_path(p)?;
                p.to_string()
            }
            None => {
                let coord = lib
                    .get("name")
                    .and_then(|v| v.as_str())
                    .ok_or("Librería sin nombre Maven.")?;
                maven_coordinate_to_path(coord)?
            }
        };
        let sha1 = match artifact.get("sha1").and_then(|v| v.as_str()) {
            Some(s) if is_valid_hex(s, 40) => s.to_ascii_lowercase(),
            _ => fetch_maven_sha1(client, url).await?,
        };
        return Ok(Some(DownloadTask {
            url: url.to_string(),
            dest: libraries_dir.join(safe_relative_path(&path_str)?),
            expected_sha1: sha1,
            label: path_str,
        }));
    }

    // Librerías sin sección `downloads` (Fabric, Quilt, Forge/NeoForge Maven)
    if let Some(name) = lib.get("name").and_then(|v| v.as_str()) {
        let rel = maven_coordinate_to_path(name)?;
        let base_url = lib
            .get("url")
            .and_then(|v| v.as_str())
            .unwrap_or("https://libraries.minecraft.net/");
        let full_url = format!("{}/{}", base_url.trim_end_matches('/'), rel);
        validate_https_url(&full_url, ALLOWED_MINECRAFT_HOSTS)?;

        let sha1 = match lib.get("sha1").and_then(|v| v.as_str()) {
            Some(s) if is_valid_hex(s, 40) => s.to_ascii_lowercase(),
            _ => fetch_maven_sha1(client, &full_url).await?,
        };
        return Ok(Some(DownloadTask {
            url: full_url,
            dest: libraries_dir.join(safe_relative_path(&rel)?),
            expected_sha1: sha1,
            label: name.to_string(),
        }));
    }

    Ok(None)
}

async fn install_forge_or_neoforge(
    app: &AppHandle,
    client: &Client,
    instance_id: &str,
    mc_version: &str,
    loader: &str,
    loader_version: Option<&str>,
    core_dir: &Path,
    java_path: Option<&str>,
) -> Result<(Value, String), String> {
    let is_neoforge = loader.eq_ignore_ascii_case("neoforge");
    let (resolved_version, installer_url, stored_loader_version) = if is_neoforge {
        let xml_bytes = fetch_bytes_limited(
            client,
            "https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml",
            ALLOWED_MINECRAFT_HOSTS,
            4 * 1024 * 1024,
        )
        .await?;
        let xml = String::from_utf8_lossy(&xml_bytes);
        let versions = parse_xml_versions(&xml);

        let prefix = neoforge_version_prefix(mc_version)?;

        let chosen = if let Some(req) = loader_version {
            versions
                .iter()
                .find(|v| v.as_str() == req)
                .cloned()
                .ok_or_else(|| format!("Versión de NeoForge no encontrada: {req}"))?
        } else {
            versions
                .iter()
                .filter(|v| v.starts_with(&prefix) && !v.contains("beta"))
                .last()
                .or_else(|| versions.iter().filter(|v| v.starts_with(&prefix)).last())
                .cloned()
                .ok_or_else(|| format!("NeoForge no está disponible para Minecraft {mc_version}"))?
        };

        let url = format!(
            "https://maven.neoforged.net/releases/net/neoforged/neoforge/{chosen}/neoforge-{chosen}-installer.jar"
        );
        (chosen.clone(), url, chosen)
    } else {
        let promos: Value = fetch_json_verified(
            client,
            "https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json",
        )
        .await?;
        let build = if let Some(req) = loader_version {
            req.to_string()
        } else {
            promos["promos"]
                .get(format!("{mc_version}-recommended"))
                .or_else(|| promos["promos"].get(format!("{mc_version}-latest")))
                .and_then(|v| v.as_str())
                .ok_or_else(|| format!("Forge no está disponible para Minecraft {mc_version}"))?
                .to_string()
        };
        if !build
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
        {
            return Err("Versión de Forge inválida.".to_string());
        }
        let full_ver = format!("{mc_version}-{build}");
        let url = format!(
            "https://maven.minecraftforge.net/net/minecraftforge/forge/{full_ver}/forge-{full_ver}-installer.jar"
        );
        (full_ver, url, build)
    };

    emit_progress(
        app,
        instance_id,
        "installing",
        &format!("Descargando instalador {loader}"),
        28,
        &resolved_version,
        None,
    );

    let installer_sha1 = fetch_maven_sha1(client, &installer_url).await?;
    let installers_dir = core_dir.join("installers");
    fs::create_dir_all(&installers_dir)
        .await
        .map_err(|e| format!("No se pudo crear carpeta de instaladores: {e}"))?;
    let installer_file = safe_relative_path(&format!("{loader}-{resolved_version}-installer.jar"))?;
    let installer_path = installers_dir.join(installer_file);

    download_verified_sha1(
        client,
        &installer_url,
        ALLOWED_MINECRAFT_HOSTS,
        &installer_path,
        &installer_sha1,
        MAX_ARTIFACT_BYTES,
        &format!("{loader} installer"),
    )
    .await?;

    // Extraer version.json del JAR del instalador de forma segura
    let installer_path_clone = installer_path.clone();
    let loader_profile: Value = tokio::task::spawn_blocking(move || -> Result<Value, String> {
        let file = std::fs::File::open(&installer_path_clone)
            .map_err(|e| format!("No se pudo abrir el instalador: {e}"))?;
        let mut zip =
            zip::ZipArchive::new(file).map_err(|e| format!("Instalador JAR inválido: {e}"))?;
        let mut entry = zip
            .by_name("version.json")
            .map_err(|_| "Instalador antiguo no compatible: falta version.json.".to_string())?;
        if entry.size() > MAX_JSON_BYTES as u64 {
            return Err("version.json del instalador supera el límite permitido.".to_string());
        }
        let mut text = String::new();
        entry
            .read_to_string(&mut text)
            .map_err(|e| format!("Error leyendo version.json del instalador: {e}"))?;
        serde_json::from_str::<Value>(&text)
            .map_err(|e| format!("version.json del instalador es inválido: {e}"))
    })
    .await
    .map_err(|e| format!("Error procesando instalador: {e}"))??;

    // Ejecutar instalador oficial en el directorio core serializado por mutex y con timeout
    let _installer_guard = LOADER_INSTALLER_LOCK
        .get_or_init(|| Mutex::new(()))
        .lock()
        .await;
    let marker_path = installers_dir.join(format!("{loader}-{resolved_version}.installed"));
    if !fs::try_exists(&marker_path).await.unwrap_or(false) {
        let profiles_file = core_dir.join("launcher_profiles.json");
        if !fs::try_exists(&profiles_file).await.unwrap_or(false) {
            atomic_write_bytes(&profiles_file, br#"{"profiles":{}}"#).await?;
        }

        let java_bin = crate::java::resolve_any_java(app, java_path).await?;

        emit_progress(
            app,
            instance_id,
            "installing",
            &format!("Ejecutando instalador oficial {loader}"),
            34,
            &resolved_version,
            None,
        );

        let mut cmd = AsyncCommand::new(&java_bin);
        cmd.arg("-jar")
            .arg(&installer_path)
            .arg("--installClient")
            .arg(core_dir)
            .current_dir(core_dir)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);

        #[cfg(target_os = "windows")]
        {
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let output = tokio::time::timeout(Duration::from_secs(300), cmd.output())
            .await
            .map_err(|_| {
                format!("El instalador oficial de {loader} superó el tiempo máximo (5 minutos).")
            })?
            .map_err(|e| {
                format!(
                    "No se pudo ejecutar Java ('{java_bin}') para instalar {loader}. Configura una ruta Java válida en Ajustes: {e}"
                )
            })?;

        if !output.status.success() {
            let stderr = String::from_utf8_lossy(&output.stderr);
            return Err(format!(
                "El instalador oficial de {loader} falló (código {:?}): {}",
                output.status.code(),
                stderr.chars().take(600).collect::<String>()
            ));
        }

        atomic_write_bytes(&marker_path, resolved_version.as_bytes()).await?;
    }

    Ok((loader_profile, stored_loader_version))
}

fn neoforge_version_prefix(mc_version: &str) -> Result<String, String> {
    let mc_parts: Vec<&str> = mc_version.split('.').collect();
    if mc_parts.first() == Some(&"1") && mc_parts.len() >= 2 {
        let minor = mc_parts[1];
        let patch = mc_parts.get(2).copied().unwrap_or("0");
        Ok(format!("{minor}.{patch}."))
    } else if mc_parts.len() >= 2 {
        Ok(format!("{}.{}.", mc_parts[0], mc_parts[1]))
    } else {
        Err(format!(
            "Versión de Minecraft no compatible con NeoForge: {mc_version}"
        ))
    }
}

fn parse_xml_versions(xml: &str) -> Vec<String> {
    let mut versions: Vec<String> = Vec::new();
    let mut rest = xml;
    while let Some(start) = rest.find("<version>") {
        let after = &rest[start + 9..];
        if let Some(end) = after.find("</version>") {
            let value = after[..end].trim().to_string();
            if !value.is_empty() {
                versions.push(value);
            }
            rest = &after[end + 10..];
        } else {
            break;
        }
    }
    versions
}

fn version_sort_key(version: &str) -> Vec<u64> {
    version
        .split(|c: char| !c.is_ascii_digit())
        .filter(|s| !s.is_empty())
        .map(|s| s.parse::<u64>().unwrap_or(0))
        .collect()
}

fn sort_versions_descending(versions: &mut Vec<String>) {
    versions.sort_by(|a, b| {
        version_sort_key(b)
            .cmp(&version_sort_key(a))
            .then_with(|| b.cmp(a))
    });
    versions.dedup();
}

fn build_loader_version_entries(
    mut versions: Vec<String>,
    recommended: Option<String>,
    latest: Option<String>,
    preserve_order: bool,
) -> Vec<LoaderVersionEntry> {
    if !preserve_order {
        sort_versions_descending(&mut versions);
    } else {
        let mut seen = std::collections::HashSet::new();
        versions.retain(|v| seen.insert(v.clone()));
    }
    let mut entries: Vec<LoaderVersionEntry> = versions
        .into_iter()
        .map(|version| LoaderVersionEntry {
            recommended: recommended.as_deref() == Some(version.as_str()),
            latest: latest.as_deref() == Some(version.as_str()),
            version,
        })
        .collect();
    if !preserve_order {
        entries.sort_by(|a, b| {
            (b.recommended as u8, b.latest as u8)
                .cmp(&(a.recommended as u8, a.latest as u8))
        });
    }
    entries
}

#[tauri::command]
pub async fn fetch_loader_versions(
    mc_version: String,
    loader: String,
) -> Result<Vec<LoaderVersionEntry>, String> {
    let clean_version = mc_version.trim().to_string();
    if clean_version.is_empty()
        || clean_version.len() > 60
        || !clean_version
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
    {
        return Err("Versión de Minecraft inválida.".to_string());
    }
    let client = hardened_http_client(25)?;
    match loader.trim().to_ascii_lowercase().as_str() {
        "forge" => {
            let xml_bytes = fetch_bytes_limited(
                &client,
                "https://maven.minecraftforge.net/net/minecraftforge/forge/maven-metadata.xml",
                ALLOWED_MINECRAFT_HOSTS,
                8 * 1024 * 1024,
            )
            .await?;
            let xml = String::from_utf8_lossy(&xml_bytes);
            let prefix = format!("{clean_version}-");
            let builds: Vec<String> = parse_xml_versions(&xml)
                .into_iter()
                .filter_map(|full| full.strip_prefix(&prefix).map(|s| s.to_string()))
                .filter(|build| {
                    !build.is_empty()
                        && build.len() <= 60
                        && build
                            .bytes()
                            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
                })
                .collect();
            if builds.is_empty() {
                return Ok(Vec::new());
            }
            let promos: Value = fetch_json_verified(
                &client,
                "https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json",
            )
            .await
            .unwrap_or(Value::Null);
            let recommended = promos["promos"]
                .get(format!("{clean_version}-recommended"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let latest = promos["promos"]
                .get(format!("{clean_version}-latest"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            Ok(build_loader_version_entries(builds, recommended, latest, false))
        }
        "neoforge" => {
            let xml_bytes = fetch_bytes_limited(
                &client,
                "https://maven.neoforged.net/releases/net/neoforged/neoforge/maven-metadata.xml",
                ALLOWED_MINECRAFT_HOSTS,
                4 * 1024 * 1024,
            )
            .await?;
            let xml = String::from_utf8_lossy(&xml_bytes);
            let prefix = neoforge_version_prefix(&clean_version)?;
            let versions: Vec<String> = parse_xml_versions(&xml)
                .into_iter()
                .filter(|v| v.starts_with(&prefix))
                .collect();
            if versions.is_empty() {
                return Ok(Vec::new());
            }
            let mut sorted = versions.clone();
            sort_versions_descending(&mut sorted);
            let recommended = versions
                .iter()
                .filter(|v| v.starts_with(&prefix) && !v.contains("beta"))
                .last()
                .cloned()
                .or_else(|| sorted.first().cloned());
            let latest = sorted.first().cloned();
            Ok(build_loader_version_entries(versions, recommended, latest, false))
        }
        "fabric" => {
            let url = format!("https://meta.fabricmc.net/v2/versions/loader/{clean_version}");
            let list: Vec<Value> = fetch_json_verified(&client, &url).await?;
            let versions: Vec<String> = list
                .iter()
                .filter_map(|item| {
                    item["loader"]["version"].as_str().map(|s| s.to_string())
                })
                .collect();
            let recommended = list
                .iter()
                .find(|item| item["loader"]["stable"].as_bool() == Some(true))
                .and_then(|item| item["loader"]["version"].as_str())
                .map(|s| s.to_string())
                .or_else(|| versions.first().cloned());
            let latest = versions.first().cloned();
            Ok(build_loader_version_entries(versions, recommended, latest, true))
        }
        "quilt" => {
            let url = format!("https://meta.quiltmc.org/v3/versions/loader/{clean_version}");
            let list: Vec<Value> = fetch_json_verified(&client, &url).await?;
            let versions: Vec<String> = list
                .iter()
                .filter_map(|item| {
                    item["loader"]["version"].as_str().map(|s| s.to_string())
                })
                .collect();
            let recommended = versions.first().cloned();
            let latest = recommended.clone();
            Ok(build_loader_version_entries(versions, recommended, latest, true))
        }
        "vanilla" => Ok(Vec::new()),
        _ => Err("Cargador de mods no soportado.".to_string()),
    }
}

async fn resolve_loader_profile(
    app: &AppHandle,
    client: &Client,
    instance_id: &str,
    mc_version: &str,
    loader: &str,
    loader_version: Option<&str>,
    core_dir: &Path,
    java_path: Option<&str>,
) -> Result<Option<(Value, String)>, String> {
    let clean_req = loader_version
        .map(|s| s.trim())
        .filter(|s| !s.is_empty() && *s != "recommended");

    match loader.to_ascii_lowercase().as_str() {
        "vanilla" => Ok(None),
        "fabric" => {
            let meta_url = format!("https://meta.fabricmc.net/v2/versions/loader/{mc_version}");
            let list: Vec<Value> = fetch_json_verified(client, &meta_url).await?;
            let chosen = if let Some(ver) = clean_req {
                list.iter()
                    .find(|item| item["loader"]["version"].as_str() == Some(ver))
                    .ok_or_else(|| format!("Versión de Fabric {ver} no disponible para {mc_version}"))?
            } else {
                list.iter()
                    .find(|item| item["loader"]["stable"].as_bool() == Some(true))
                    .or_else(|| list.first())
                    .ok_or_else(|| format!("Fabric no está disponible para Minecraft {mc_version}"))?
            };
            let l_ver = chosen["loader"]["version"]
                .as_str()
                .ok_or("Versión de Fabric inválida.")?;
            let profile_url = format!(
                "https://meta.fabricmc.net/v2/versions/loader/{mc_version}/{l_ver}/profile/json"
            );
            let profile: Value = fetch_json_verified(client, &profile_url).await?;
            Ok(Some((profile, l_ver.to_string())))
        }
        "quilt" => {
            let meta_url = format!("https://meta.quiltmc.org/v3/versions/loader/{mc_version}");
            let list: Vec<Value> = fetch_json_verified(client, &meta_url).await?;
            let chosen = if let Some(ver) = clean_req {
                list.iter()
                    .find(|item| item["loader"]["version"].as_str() == Some(ver))
                    .ok_or_else(|| format!("Versión de Quilt {ver} no disponible para {mc_version}"))?
            } else {
                list.first()
                    .ok_or_else(|| format!("Quilt no está disponible para Minecraft {mc_version}"))?
            };
            let l_ver = chosen["loader"]["version"]
                .as_str()
                .ok_or("Versión de Quilt inválida.")?;
            let profile_url = format!(
                "https://meta.quiltmc.org/v3/versions/loader/{mc_version}/{l_ver}/profile/json"
            );
            let profile: Value = fetch_json_verified(client, &profile_url).await?;
            Ok(Some((profile, l_ver.to_string())))
        }
        "forge" | "neoforge" => {
            let (profile, resolved_loader_version) = install_forge_or_neoforge(
                app,
                client,
                instance_id,
                mc_version,
                loader,
                clean_req,
                core_dir,
                java_path,
            )
            .await?;
            Ok(Some((profile, resolved_loader_version)))
        }
        other => Err(format!("Cargador de mods no soportado: {other}")),
    }
}

#[tauri::command]
pub async fn fetch_minecraft_versions() -> Result<Vec<MinecraftVersionEntry>, String> {
    let client = hardened_http_client(30)?;
    let manifest: VersionManifest = fetch_json_verified(&client, MOJANG_MANIFEST_URL).await?;
    Ok(manifest
        .versions
        .into_iter()
        .map(|v| MinecraftVersionEntry {
            id: v.id,
            version_type: v.version_type,
            release_time: v.release_time,
        })
        .collect())
}

pub async fn install_instance_internal(
    app: &AppHandle,
    instance_id: &str,
    mc_version: &str,
    loader: &str,
    loader_version: Option<&str>,
    java_path: Option<&str>,
) -> Result<String, String> {
    let valid_id = instances::validate_instance_id(instance_id)?;
    let clean_version = mc_version.trim().to_string();
    if clean_version.is_empty()
        || clean_version.len() > 60
        || !clean_version
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-' | b'_'))
    {
        return Err("Versión de Minecraft inválida.".to_string());
    }

    let result = install_inner(
        app,
        &valid_id,
        &clean_version,
        loader,
        loader_version,
        java_path,
    )
    .await;

    match &result {
        Ok(_) => {
            let _ = instances::mark_instance_installed(app, &valid_id, true).await;
            emit_progress(app, &valid_id, "installed", "Instalado", 100, "", None);
        }
        Err(err) => {
            emit_progress(
                app,
                &valid_id,
                "error",
                "Error de instalación",
                0,
                "",
                Some(err.clone()),
            );
        }
    }

    result
}

#[tauri::command]
pub async fn install_minecraft_instance(
    app: AppHandle,
    content_state: State<'_, crate::content::ContentState>,
    launcher_state: State<'_, crate::launcher::LauncherState>,
    instance_id: String,
    mc_version: String,
    loader: String,
    loader_version: Option<String>,
    java_path: Option<String>,
) -> Result<String, String> {
    let valid_id = instances::validate_instance_id(&instance_id)?;
    {
        let running = launcher_state.running.lock().await;
        if running.contains_key(&valid_id) {
            return Err(
                "No se puede reinstalar una instancia mientras Minecraft está en ejecución."
                    .to_string(),
            );
        }
    }
    {
        let mut active = content_state.active_installs.lock().await;
        if !active.insert(valid_id.clone()) {
            return Err("Esta instancia ya se está instalando actualmente.".to_string());
        }
    }

    let result = install_instance_internal(
        &app,
        &valid_id,
        &mc_version,
        &loader,
        loader_version.as_deref(),
        java_path.as_deref(),
    )
    .await;

    {
        let mut active = content_state.active_installs.lock().await;
        active.remove(&valid_id);
    }

    result
}

async fn install_inner(
    app: &AppHandle,
    instance_id: &str,
    mc_version: &str,
    loader: &str,
    loader_version: Option<&str>,
    java_path: Option<&str>,
) -> Result<String, String> {
    let app_data = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("No se pudo obtener app_data_dir: {e}"))?;
    let core_dir = app_data.join("minecraft_core");
    let instance_dir = instances::instance_dir(app, instance_id)?;
    fs::create_dir_all(&core_dir)
        .await
        .map_err(|e| format!("No se pudo crear minecraft_core: {e}"))?;
    fs::create_dir_all(&instance_dir)
        .await
        .map_err(|e| format!("No se pudo crear carpeta de instancia: {e}"))?;

    let client = hardened_http_client(120)?;

    // 1. Obtener manifiesto oficial de Mojang y verificar SHA-1 del JSON de versión
    emit_progress(
        app,
        instance_id,
        "installing",
        "Consultando manifiesto oficial de Mojang",
        2,
        "version_manifest_v2.json",
        None,
    );

    let manifest: VersionManifest = fetch_json_verified(&client, MOJANG_MANIFEST_URL).await?;
    let version_entry = manifest
        .versions
        .into_iter()
        .find(|v| v.id == mc_version)
        .ok_or_else(|| format!("La versión {mc_version} no existe en el manifiesto oficial."))?;

    let version_dir = core_dir.join("versions").join(safe_relative_path(mc_version)?);
    fs::create_dir_all(&version_dir)
        .await
        .map_err(|e| format!("No se pudo crear directorio de versión: {e}"))?;

    let version_json_path = version_dir.join(format!("{mc_version}.json"));
    download_verified_sha1(
        &client,
        &version_entry.url,
        ALLOWED_MINECRAFT_HOSTS,
        &version_json_path,
        &version_entry.sha1,
        MAX_JSON_BYTES as u64,
        &format!("{mc_version}.json"),
    )
    .await?;

    let version_raw = fs::read_to_string(&version_json_path)
        .await
        .map_err(|e| format!("No se pudo leer el perfil oficial: {e}"))?;
    let version_json: Value = serde_json::from_str(&version_raw)
        .map_err(|e| format!("Perfil oficial de versión inválido: {e}"))?;

    // 1.5. Asegurar e instalar automáticamente la versión exacta de Java que exige este Minecraft (8/17/21/25)
    let required_java = version_json["javaVersion"]["majorVersion"]
        .as_u64()
        .unwrap_or(8) as u32;
    let target_java = crate::java::canonical_java_major(required_java);
    let instance_java = instances::read_instance_file(&instance_dir)
        .await
        .ok()
        .and_then(|inst| inst.java_path);
    emit_progress(
        app,
        instance_id,
        "installing",
        &format!("Verificando Java {target_java} para Minecraft {mc_version}"),
        4,
        &format!("Eclipse Temurin Java {target_java}"),
        None,
    );
    let (resolved_java_bin, _) = crate::java::resolve_best_java(
        app,
        instance_java.as_deref(),
        java_path,
        required_java,
    )
    .await?;

    // 2. Descargar client.jar con verificación SHA-1 obligatoria
    let client_url = version_json["downloads"]["client"]["url"]
        .as_str()
        .ok_or("URL de client.jar ausente en el perfil oficial.")?;
    let client_sha1 = version_json["downloads"]["client"]["sha1"]
        .as_str()
        .ok_or("SHA-1 de client.jar ausente en el perfil oficial.")?;
    let client_jar_path = version_dir.join(format!("{mc_version}.jar"));

    run_download_batch(
        app,
        &client,
        instance_id,
        "Descargando cliente de Minecraft",
        5.0,
        15.0,
        vec![DownloadTask {
            url: client_url.to_string(),
            dest: client_jar_path,
            expected_sha1: client_sha1.to_string(),
            label: format!("{mc_version}.jar"),
        }],
    )
    .await?;

    // 3. Recolectar librerías Vanilla + nativos (aislados por instancia) + cargador de mods
    let libraries_dir = core_dir.join("libraries");
    let natives_dir = instance_dir.join("natives");
    let mut lib_tasks: Vec<DownloadTask> = Vec::new();
    let mut native_extractions: Vec<(PathBuf, Vec<String>)> = Vec::new();

    if let Some(libs) = version_json["libraries"].as_array() {
        for lib in libs {
            if !check_rules(lib.get("rules")) {
                continue;
            }
            if let Some(task) = resolve_library_download_task(&client, lib, &libraries_dir).await? {
                lib_tasks.push(task);
            }

            if let Some(classifier_tpl) = lib["natives"][current_os_name()].as_str() {
                let arch_bits = if current_arch_name() == "x86" {
                    "32"
                } else {
                    "64"
                };
                let classifier_key = classifier_tpl.replace("${arch}", arch_bits);
                if let Some(native_obj) = lib["downloads"]["classifiers"]
                    .get(&classifier_key)
                    .and_then(|v| v.as_object())
                {
                    let url = native_obj
                        .get("url")
                        .and_then(|v| v.as_str())
                        .ok_or("Nativo sin URL.")?;
                    let path_str = native_obj
                        .get("path")
                        .and_then(|v| v.as_str())
                        .ok_or("Nativo sin ruta.")?;
                    let sha1 = native_obj
                        .get("sha1")
                        .and_then(|v| v.as_str())
                        .ok_or("Nativo sin SHA-1 verificable.")?;
                    let dest = libraries_dir.join(safe_relative_path(path_str)?);
                    let excludes = lib["extract"]["exclude"]
                        .as_array()
                        .map(|arr| {
                            arr.iter()
                                .filter_map(|v| v.as_str().map(|s| s.to_string()))
                                .collect::<Vec<_>>()
                        })
                        .unwrap_or_default();
                    native_extractions.push((dest.clone(), excludes));
                    lib_tasks.push(DownloadTask {
                        url: url.to_string(),
                        dest,
                        expected_sha1: sha1.to_string(),
                        label: format!("Nativo ({classifier_key})"),
                    });
                }
            }
        }
    }

    // Resolver cargador de mods (Fabric / Quilt / Forge / NeoForge) usando el Java exacto resuelto arriba
    if let Some((loader_profile, resolved_loader_version)) = resolve_loader_profile(
        app,
        &client,
        instance_id,
        mc_version,
        loader,
        loader_version,
        &core_dir,
        Some(resolved_java_bin.as_str()),
    )
    .await?
    {
        // Guardar en la instancia la versión real del cargador resuelta (Forge, NeoForge, Fabric...)
        if let Ok(mut instance_meta) = instances::read_instance_file(&instance_dir).await {
            if instance_meta.loader_version.as_deref() != Some(resolved_loader_version.as_str()) {
                instance_meta.loader_version = Some(resolved_loader_version.clone());
                let _ = instances::write_instance_atomic(&instance_dir, &instance_meta).await;
            }
        }
        // Validar que el perfil del cargador corresponde a la versión de Minecraft solicitada
        if let Some(inherits) = loader_profile["inheritsFrom"].as_str() {
            if inherits != mc_version {
                return Err(format!(
                    "El perfil de {loader} hereda de {inherits}, no de {mc_version}."
                ));
            }
        }

        let loader_json_path = instance_dir.join("loader_profile.json");
        let serialized = serde_json::to_string_pretty(&loader_profile)
            .map_err(|e| format!("Error serializando loader_profile.json: {e}"))?;
        atomic_write_bytes(&loader_json_path, serialized.as_bytes()).await?;

        if let Some(loader_libs) = loader_profile["libraries"].as_array() {
            for lib in loader_libs {
                if !check_rules(lib.get("rules")) {
                    continue;
                }
                // Si el instalador Forge/NeoForge ya generó localmente una librería sin URL remota, verificar que exista
                let has_url = lib["downloads"]["artifact"]["url"].is_string()
                    || lib["url"].is_string()
                    || lib["downloads"].is_null();
                if !has_url {
                    continue;
                }
                if let Some(task) =
                    resolve_library_download_task(&client, lib, &libraries_dir).await?
                {
                    lib_tasks.push(task);
                }
            }
        }
    } else {
        // Si es Vanilla, limpiar cualquier loader_profile.json obsoleto
        let old_loader = instance_dir.join("loader_profile.json");
        if fs::try_exists(&old_loader).await.unwrap_or(false) {
            let _ = fs::remove_file(old_loader).await;
        }
    }

    // Deduplicar librerías por ruta destino
    let mut unique_libs: HashMap<PathBuf, DownloadTask> = HashMap::new();
    for task in lib_tasks {
        unique_libs.insert(task.dest.clone(), task);
    }

    run_download_batch(
        app,
        &client,
        instance_id,
        "Descargando librerías y cargador",
        35.0,
        30.0,
        unique_libs.into_values().collect(),
    )
    .await?;

    // Extraer nativos de manera segura (limpiando primero la carpeta)
    if !native_extractions.is_empty() {
        let _ = fs::remove_dir_all(&natives_dir).await;
        let natives_dir_clone = natives_dir.clone();
        tokio::task::spawn_blocking(move || -> Result<(), String> {
            for (jar_path, excludes) in native_extractions {
                if jar_path.exists() {
                    extract_natives_safely(&jar_path, &natives_dir_clone, &excludes)?;
                }
            }
            Ok(())
        })
        .await
        .map_err(|e| format!("Error extrayendo nativos: {e}"))??;
    }

    // 4. Descargar índice de recursos y assets verificando SHA-1
    let asset_index_id = version_json["assetIndex"]["id"]
        .as_str()
        .ok_or("assetIndex.id ausente en el perfil oficial.")?;
    let asset_index_url = version_json["assetIndex"]["url"]
        .as_str()
        .ok_or("assetIndex.url ausente en el perfil oficial.")?;
    let asset_index_sha1 = version_json["assetIndex"]["sha1"]
        .as_str()
        .ok_or("assetIndex.sha1 ausente en el perfil oficial.")?;

    let indexes_dir = core_dir.join("assets").join("indexes");
    let safe_index_id = safe_relative_path(asset_index_id)?;
    let index_file_path = indexes_dir.join(format!("{}.json", safe_index_id.to_string_lossy()));

    download_verified_sha1(
        &client,
        asset_index_url,
        ALLOWED_MINECRAFT_HOSTS,
        &index_file_path,
        asset_index_sha1,
        MAX_JSON_BYTES as u64,
        "Índice de recursos",
    )
    .await?;

    let index_raw = fs::read_to_string(&index_file_path)
        .await
        .map_err(|e| format!("No se pudo leer el índice de recursos: {e}"))?;
    let index_json: Value = serde_json::from_str(&index_raw)
        .map_err(|e| format!("Índice de recursos inválido: {e}"))?;

    let objects_dir = core_dir.join("assets").join("objects");
    let mut unique_assets: HashMap<String, DownloadTask> = HashMap::new();
    let mut legacy_mappings: Vec<(String, String)> = Vec::new();

    if let Some(objects) = index_json["objects"].as_object() {
        if objects.len() > 100_000 {
            return Err("El índice de recursos supera el límite de seguridad.".to_string());
        }
        for (asset_name, obj) in objects {
            let hash = obj["hash"]
                .as_str()
                .ok_or("Recurso sin hash SHA-1.")?
                .to_ascii_lowercase();
            if !is_valid_hex(&hash, 40) {
                return Err(format!("Hash SHA-1 de recurso inválido: {asset_name}"));
            }
            let prefix = &hash[..2];
            let url = format!("https://resources.download.minecraft.net/{prefix}/{hash}");
            let dest = objects_dir.join(prefix).join(&hash);
            unique_assets.entry(hash.clone()).or_insert(DownloadTask {
                url,
                dest,
                expected_sha1: hash.clone(),
                label: asset_name.clone(),
            });
            legacy_mappings.push((asset_name.clone(), hash));
        }
    }

    run_download_batch(
        app,
        &client,
        instance_id,
        "Verificando recursos (Assets)",
        65.0,
        33.0,
        unique_assets.into_values().collect(),
    )
    .await?;

    // Mapear assets legacy (virtual / map_to_resources) si la versión lo requiere
    let is_virtual = index_json["virtual"].as_bool().unwrap_or(false);
    let map_to_resources = index_json["map_to_resources"].as_bool().unwrap_or(false);
    if is_virtual || map_to_resources {
        let virtual_dir = core_dir.join("assets").join("virtual").join(&safe_index_id);
        let resources_dir = instance_dir.join("resources");
        for (name, hash) in legacy_mappings {
            let rel = safe_relative_path(&name)?;
            let src = objects_dir.join(&hash[..2]).join(&hash);
            if is_virtual {
                let dst = virtual_dir.join(&rel);
                if let Some(parent) = dst.parent() {
                    fs::create_dir_all(parent).await.ok();
                }
                let _ = fs::copy(&src, &dst).await;
            }
            if map_to_resources {
                let dst = resources_dir.join(&rel);
                if let Some(parent) = dst.parent() {
                    fs::create_dir_all(parent).await.ok();
                }
                let _ = fs::copy(&src, &dst).await;
            }
        }
    }

    Ok(format!(
        "Instancia {instance_id} instalada y verificada (SHA-1)."
    ))
}

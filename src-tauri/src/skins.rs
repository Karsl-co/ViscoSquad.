use std::io::{Cursor, Write};
use std::path::{Path, PathBuf};

use base64::{engine::general_purpose, Engine as _};
use image::{DynamicImage, GenericImageView, ImageFormat, RgbaImage};
use reqwest::multipart::{Form, Part};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tokio::fs;
use uuid::Uuid;
use zip::{write::SimpleFileOptions, CompressionMethod, ZipWriter};

use crate::auth;
use crate::instances;
use crate::models::{Account, AccountKind};
use crate::security::{
    atomic_write_bytes, fetch_bytes_limited, hardened_http_client, redact_sensitive_log,
    ALLOWED_SKIN_HOSTS,
};

const MAX_SKIN_BYTES: usize = 1024 * 1024; // 1 MB
const ORBYN_SKIN_PACK_FILE: &str = "OrbynSkin.zip";
static ACCOUNT_SKIN_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
const DEFAULT_SKINS: &[&str] = &[
    "Steve", "Alex", "Zuri", "Sunny", "Noor", "Makena", "Kai", "Efe",
];
const ALL_PLAYER_DEFAULT_NAMES: &[&str] = &[
    "alex", "ari", "efe", "kai", "makena", "noor", "steve", "sunny", "zuri",
];

fn default_apply_local_pack() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SavedSkin {
    pub id: String,
    pub name: String,
    pub model: String, // "classic" | "slim"
    pub data_url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplySkinResult {
    pub message: String,
    pub java_arguments: Vec<String>,
    pub binding: AccountLocalSkin,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AccountLocalSkin {
    pub skin: SavedSkin,
    pub provider: String,
    pub java_arguments: Vec<String>,
    #[serde(default = "default_apply_local_pack")]
    pub apply_local_pack: bool,
}

fn validate_model(model: &str) -> Result<String, String> {
    match model {
        "classic" | "slim" => Ok(model.to_string()),
        _ => Err("Modelo de skin inválido (usa 'classic' o 'slim').".to_string()),
    }
}

fn validate_skin_uuid(id: &str) -> Result<String, String> {
    let parsed = Uuid::parse_str(id).map_err(|_| "Identificador de skin inválido.".to_string())?;
    let normalized = parsed.hyphenated().to_string();
    if id != normalized {
        return Err("Formato de UUID de skin inválido.".to_string());
    }
    Ok(normalized)
}

/// Normaliza el ID de cualquier cuenta (UUID con guiones para cuentas locales u hex de 32 caracteres
/// sin guiones para cuentas Microsoft) a formato UUID con guiones seguro para rutas de archivo.
fn normalize_account_uuid(id: &str) -> Result<String, String> {
    let parsed =
        Uuid::parse_str(id.trim()).map_err(|_| "Identificador de cuenta inválido.".to_string())?;
    Ok(parsed.hyphenated().to_string())
}

fn copy_rect_flip_x(
    src: &RgbaImage,
    dst: &mut RgbaImage,
    sx: u32,
    sy: u32,
    dx: u32,
    dy: u32,
    w: u32,
    h: u32,
) {
    for y in 0..h {
        for x in 0..w {
            let px = *src.get_pixel(sx + (w - 1 - x), sy + y);
            dst.put_pixel(dx + x, dy + y, px);
        }
    }
}

/// Convierte una skin clásica 64x32 al formato moderno 64x64 replicando brazo y pierna izquierdos
/// (necesario para que los resource packs de Minecraft 1.8–26.3 mapeen correctamente todas las extremidades).
fn upgrade_legacy_64x32_to_64x64(src: &RgbaImage) -> RgbaImage {
    let mut dst = RgbaImage::new(64, 64);
    for y in 0..32 {
        for x in 0..64 {
            dst.put_pixel(x, y, *src.get_pixel(x, y));
        }
    }
    // Pierna derecha (0..16, 16..32) -> Pierna izquierda (16..32, 48..64)
    copy_rect_flip_x(src, &mut dst, 4, 16, 20, 48, 4, 4); // top
    copy_rect_flip_x(src, &mut dst, 8, 16, 24, 48, 4, 4); // bottom
    copy_rect_flip_x(src, &mut dst, 0, 20, 24, 52, 4, 12); // outer
    copy_rect_flip_x(src, &mut dst, 4, 20, 20, 52, 4, 12); // front
    copy_rect_flip_x(src, &mut dst, 8, 20, 16, 52, 4, 12); // inner
    copy_rect_flip_x(src, &mut dst, 12, 20, 28, 52, 4, 12); // back

    // Brazo derecho (40..56, 16..32) -> Brazo izquierdo (32..48, 48..64)
    copy_rect_flip_x(src, &mut dst, 44, 16, 36, 48, 4, 4); // top
    copy_rect_flip_x(src, &mut dst, 48, 16, 40, 48, 4, 4); // bottom
    copy_rect_flip_x(src, &mut dst, 40, 20, 40, 52, 4, 12); // outer
    copy_rect_flip_x(src, &mut dst, 44, 20, 36, 52, 4, 12); // front
    copy_rect_flip_x(src, &mut dst, 48, 20, 32, 52, 4, 12); // inner
    copy_rect_flip_x(src, &mut dst, 52, 20, 44, 52, 4, 12); // back
    dst
}

/// Valida cabecera PNG, límite de tamaño (1 MB), decodificación completa de imagen
/// y dimensiones exactas de Minecraft (64x64 o 64x32), re-codificando a PNG RGBA8 limpio
/// (evita rechazos de Mojang/Minecraft por paletas indexadas o chunks no estándar de NameMC).
fn normalize_minecraft_skin_png(
    bytes: &[u8],
    upgrade_legacy_to_64x64: bool,
) -> Result<Vec<u8>, String> {
    if bytes.is_empty() || bytes.len() > MAX_SKIN_BYTES {
        return Err("La skin debe ser un PNG válido de hasta 1 MB.".to_string());
    }
    if bytes.len() < 24 || &bytes[0..8] != b"\x89PNG\r\n\x1a\n" {
        return Err("El archivo seleccionado no es una imagen PNG válida.".to_string());
    }
    // Check IHDR before allocating the decoded image (compressed PNGs can be huge).
    let width = u32::from_be_bytes(bytes[16..20].try_into().unwrap());
    let height = u32::from_be_bytes(bytes[20..24].try_into().unwrap());
    if width != 64 || !matches!(height, 32 | 64) {
        return Err(format!("Dimensiones inválidas ({width}x{height}). Minecraft requiere 64x64 o 64x32 píxeles."));
    }
    let decoded = image::load_from_memory_with_format(bytes, ImageFormat::Png)
        .map_err(|_| "El archivo PNG está corrupto o no es una imagen válida.".to_string())?;
    let (width, height) = decoded.dimensions();
    if !((width == 64 && height == 64) || (width == 64 && height == 32)) {
        return Err(format!(
            "Dimensiones inválidas ({width}x{height}). Minecraft requiere 64x64 o 64x32 píxeles."
        ));
    }

    let rgba = decoded.to_rgba8();
    let final_rgba = if upgrade_legacy_to_64x64 && height == 32 {
        upgrade_legacy_64x32_to_64x64(&rgba)
    } else {
        rgba
    };

    let mut out = Cursor::new(Vec::new());
    DynamicImage::ImageRgba8(final_rgba)
        .write_to(&mut out, ImageFormat::Png)
        .map_err(|e| format!("No se pudo normalizar el archivo PNG de la skin: {e}"))?;
    Ok(out.into_inner())
}

fn parse_mc_version_tuple(mc_version: &str) -> (u32, u32, u32) {
    let trimmed = mc_version.trim();
    if let Some((yy_raw, rest)) = trimmed.split_once('w') {
        if !rest.is_empty() && yy_raw.bytes().all(|b| b.is_ascii_digit()) {
            if let Ok(yy) = yy_raw.parse::<u32>() {
                if yy >= 25 {
                    return (26, 0, 0);
                }
                if yy >= 23 {
                    return (1, 20, 4);
                }
                return (1, 19, 4);
            }
        }
    }

    let parts: Vec<u32> = trimmed
        .split('.')
        .take(3)
        .filter_map(|p| {
            let digits: String = p.chars().take_while(|c| c.is_ascii_digit()).collect();
            digits.parse::<u32>().ok()
        })
        .collect();
    let major = parts.first().copied().unwrap_or(1);
    let minor = parts.get(1).copied().unwrap_or(21);
    let patch = parts.get(2).copied().unwrap_or(0);
    (major, minor, patch)
}

fn uses_file_prefix_in_options(mc_version: &str) -> bool {
    let (major, minor, _) = parse_mc_version_tuple(mc_version);
    major >= 26 || (major == 1 && minor >= 13) || major == 0
}

fn pack_mcmeta_for_version(mc_version: &str) -> String {
    let (major, minor, patch) = parse_mc_version_tuple(mc_version);

    // Minecraft 1.21.9+ y ciclo 26.x (26.1 / 26.3+): usa min_format y max_format [mayor, menor]
    if major >= 26 || (major == 1 && (minor > 21 || (minor == 21 && patch >= 9))) {
        return r#"{"pack":{"description":"Orbyn Launcher Skin","min_format":[65,0],"max_format":[999,99]}}"#
            .to_string();
    }

    // Minecraft 1.20.2 – 1.21.8: soporta supported_formats
    if major == 1 && (minor == 21 || (minor == 20 && patch >= 2)) {
        return r#"{"pack":{"description":"Orbyn Launcher Skin","pack_format":34,"supported_formats":[18,64]}}"#
            .to_string();
    }

    let legacy_format: u32 = match (major, minor, patch) {
        (1, 20, _) => 15,
        (1, 19, p) if p >= 4 => 13,
        (1, 19, 3) => 12,
        (1, 19, _) => 9,
        (1, 18, _) => 8,
        (1, 17, _) => 7,
        (1, 16, p) if p >= 2 => 6,
        (1, 16, _) | (1, 15, _) => 5,
        (1, 14, _) | (1, 13, _) => 4,
        (1, 12, _) | (1, 11, _) => 3,
        (1, 10, _) | (1, 9, _) => 2,
        _ => 1,
    };

    format!(
        r#"{{"pack":{{"description":"Orbyn Launcher Skin","pack_format":{legacy_format}}}}}"#
    )
}

fn build_skin_resource_pack_zip(mc_version: &str, png_64x64: &[u8]) -> Result<Vec<u8>, String> {
    let mut writer = ZipWriter::new(Cursor::new(Vec::new()));
    let opts = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);

    let mcmeta = pack_mcmeta_for_version(mc_version);
    writer
        .start_file("pack.mcmeta", opts)
        .map_err(|e| format!("Error creando pack.mcmeta: {e}"))?;
    writer
        .write_all(mcmeta.as_bytes())
        .map_err(|e| format!("Error escribiendo pack.mcmeta: {e}"))?;

    writer
        .start_file("pack.png", opts)
        .map_err(|e| format!("Error creando pack.png: {e}"))?;
    writer
        .write_all(png_64x64)
        .map_err(|e| format!("Error escribiendo pack.png: {e}"))?;

    // Minecraft 1.19.3 – 26.3: todas las variantes wide y slim de skins por defecto
    for variant in ["wide", "slim"] {
        for name in ALL_PLAYER_DEFAULT_NAMES {
            let entry_path = format!("assets/minecraft/textures/entity/player/{variant}/{name}.png");
            writer
                .start_file(entry_path.as_str(), opts)
                .map_err(|e| format!("Error creando entrada {entry_path}: {e}"))?;
            writer
                .write_all(png_64x64)
                .map_err(|e| format!("Error escribiendo {entry_path}: {e}"))?;
        }
    }

    // Minecraft 1.8 – 1.19.2: rutas legacy de steve.png y alex.png
    for legacy_path in [
        "assets/minecraft/textures/entity/steve.png",
        "assets/minecraft/textures/entity/alex.png",
    ] {
        writer
            .start_file(legacy_path, opts)
            .map_err(|e| format!("Error creando entrada {legacy_path}: {e}"))?;
        writer
            .write_all(png_64x64)
            .map_err(|e| format!("Error escribiendo {legacy_path}: {e}"))?;
    }

    let cursor = writer
        .finish()
        .map_err(|e| format!("Error finalizando paquete de skin ZIP: {e}"))?;
    Ok(cursor.into_inner())
}

fn update_json_pack_array(raw_value: &str, pack_id: &str, enable: bool, ensure_vanilla: bool) -> String {
    let mut list: Vec<String> = serde_json::from_str(raw_value.trim()).unwrap_or_default();
    let file_variant = format!("file/{ORBYN_SKIN_PACK_FILE}");
    list.retain(|entry| entry != &file_variant && entry != ORBYN_SKIN_PACK_FILE);

    if enable {
        if ensure_vanilla && !list.iter().any(|e| e == "vanilla") {
            list.insert(0, "vanilla".to_string());
        }
        // Al final del array = máxima prioridad de sobrescritura en Minecraft
        list.push(pack_id.to_string());
    }

    serde_json::to_string(&list).unwrap_or_else(|_| {
        if enable && ensure_vanilla {
            format!(r#"["vanilla","{pack_id}"]"#)
        } else if enable {
            format!(r#"["{pack_id}"]"#)
        } else if ensure_vanilla {
            r#"["vanilla"]"#.to_string()
        } else {
            "[]".to_string()
        }
    })
}

async fn update_options_txt_resource_pack(
    instance_dir: &Path,
    mc_version: &str,
    enable: bool,
) -> Result<(), String> {
    let options_path = instance_dir.join("options.txt");
    let modern = uses_file_prefix_in_options(mc_version);
    let pack_id = if modern {
        format!("file/{ORBYN_SKIN_PACK_FILE}")
    } else {
        ORBYN_SKIN_PACK_FILE.to_string()
    };

    let existing = match fs::read_to_string(&options_path).await {
        Ok(content) => Some(content),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => None,
        Err(err) => return Err(format!("No se pudo leer options.txt: {err}")),
    };

    let Some(content) = existing else {
        if !enable {
            return Ok(());
        }
        let initial_line = if modern {
            format!("resourcePacks:[\"vanilla\",\"{pack_id}\"]\n")
        } else {
            format!("resourcePacks:[\"{pack_id}\"]\n")
        };
        return atomic_write_bytes(&options_path, initial_line.as_bytes()).await;
    };

    let mut out_lines: Vec<String> = Vec::new();
    let mut found_resource_packs = false;

    for line in content.lines() {
        if let Some(rest) = line.strip_prefix("resourcePacks:") {
            found_resource_packs = true;
            let updated = update_json_pack_array(rest, &pack_id, enable, modern);
            out_lines.push(format!("resourcePacks:{updated}"));
        } else if let Some(rest) = line.strip_prefix("incompatibleResourcePacks:") {
            let cleaned = update_json_pack_array(rest, &pack_id, false, false);
            out_lines.push(format!("incompatibleResourcePacks:{cleaned}"));
        } else {
            out_lines.push(line.to_string());
        }
    }

    if !found_resource_packs && enable {
        let new_val = if modern {
            format!("[\"vanilla\",\"{pack_id}\"]")
        } else {
            format!("[\"{pack_id}\"]")
        };
        out_lines.push(format!("resourcePacks:{new_val}"));
    }

    let mut final_text = out_lines.join("\n");
    final_text.push('\n');
    atomic_write_bytes(&options_path, final_text.as_bytes()).await
}

async fn skins_storage_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("No se pudo resolver app_data_dir: {e}"))?
        .join("skins");
    fs::create_dir_all(&dir)
        .await
        .map_err(|e| format!("No se pudo crear la carpeta de skins: {e}"))?;
    Ok(dir)
}

async fn load_account_skin_png_bytes(
    app: &AppHandle,
    norm_account_id: &str,
    binding: &AccountLocalSkin,
) -> Result<Vec<u8>, String> {
    let dir = skins_storage_dir(app).await?;
    let acc_png = dir.join(format!("account-{norm_account_id}.png"));
    if let Ok(raw) = fs::read(&acc_png).await {
        let checked = tokio::task::spawn_blocking(move || normalize_minecraft_skin_png(&raw, true))
            .await
            .map_err(|e| format!("Error validando PNG de cuenta: {e}"))??;
        return Ok(checked);
    }

    // Respaldo transparente para cuentas con skin guardada en versiones anteriores (v0.2.0 / v0.2.1)
    let raw_b64 = binding
        .skin
        .data_url
        .strip_prefix("data:image/png;base64,")
        .ok_or_else(|| "La skin guardada del perfil no contiene una imagen PNG válida.".to_string())?;
    let decoded = general_purpose::STANDARD
        .decode(raw_b64.trim())
        .map_err(|_| "No se pudo decodificar la skin guardada del perfil.".to_string())?;
    let clean = tokio::task::spawn_blocking(move || normalize_minecraft_skin_png(&decoded, true))
        .await
        .map_err(|e| format!("Error procesando skin del perfil: {e}"))??;
    let _ = atomic_write_bytes(&acc_png, &clean).await;
    Ok(clean)
}

async fn load_account_binding(
    app: &AppHandle,
    account_id: &str,
) -> Result<Option<(String, AccountLocalSkin)>, String> {
    let Ok(norm_id) = normalize_account_uuid(account_id) else {
        return Ok(None);
    };
    let dir = skins_storage_dir(app).await?;
    let target = dir.join(format!("account-{norm_id}.json"));
    match fs::read_to_string(&target).await {
        Ok(raw) => serde_json::from_str::<AccountLocalSkin>(&raw)
            .map(|binding| Some((norm_id, binding)))
            .map_err(|e| format!("Skin local corrupta: {e}")),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(err) => Err(format!("Error leyendo skin local: {err}")),
    }
}

/// Resource-pack fallback changes default textures; CustomSkinLoader additionally
/// selects the exact player and arm model. Neither publishes a skin to other clients.
pub async fn sync_instance_skin_pack(
    app: &AppHandle,
    instance_dir: &Path,
    mc_version: &str,
    account: &Account,
) -> Result<bool, String> {
    let pack_path = instance_dir.join("resourcepacks").join(ORBYN_SKIN_PACK_FILE);

    let binding_opt = load_account_binding(app, &account.id).await?;
    let should_enable = match (&account.kind, &binding_opt) {
        (AccountKind::Offline, Some(_)) => true,
        (AccountKind::Microsoft, Some((_, binding))) => binding.apply_local_pack,
        _ => false,
    };

    if !should_enable {
        if fs::try_exists(&pack_path).await.unwrap_or(false) {
            let _ = fs::remove_file(&pack_path).await;
        }
        update_options_txt_resource_pack(instance_dir, mc_version, false).await?;
        sync_custom_skin_loader(instance_dir, None).await?;
        return Ok(false);
    }

    let Some((norm_id, binding)) = binding_opt else {
        return Ok(false);
    };
    let png_64x64 = load_account_skin_png_bytes(app, &norm_id, &binding).await?;
    sync_custom_skin_loader(instance_dir, Some((account, &binding, &png_64x64))).await?;
    let mc_ver_owned = mc_version.to_string();
    let zip_bytes =
        tokio::task::spawn_blocking(move || build_skin_resource_pack_zip(&mc_ver_owned, &png_64x64))
            .await
            .map_err(|e| format!("Error generando paquete de skin: {e}"))??;

    atomic_write_bytes(&pack_path, &zip_bytes).await?;
    update_options_txt_resource_pack(instance_dir, mc_version, true).await?;
    Ok(true)
}

async fn sync_all_installed_instances_skin_pack(app: &AppHandle, account: &Account) -> usize {
    let Ok(root) = instances::instances_root(app) else {
        return 0;
    };
    let Ok(mut entries) = fs::read_dir(&root).await else {
        return 0;
    };

    let mut synced = 0usize;
    while let Ok(Some(entry)) = entries.next_entry().await {
        let path = entry.path();
        let Ok(ft) = entry.file_type().await else {
            continue;
        };
        if !ft.is_dir() {
            continue;
        }
        let dir_name = entry.file_name().to_string_lossy().to_string();
        if instances::validate_instance_id(&dir_name).is_err() {
            continue;
        }
        let Ok(inst) = instances::read_instance_file(&path).await else {
            continue;
        };
        if !inst.installed {
            continue;
        }
        if sync_instance_skin_pack(app, &path, &inst.version, account)
            .await
            .is_ok()
        {
            synced += 1;
        }
    }
    synced
}

/// Local CustomSkinAPI files are resolved relative to CustomSkinLoader's DATA_DIR.
/// Preserve the user's providers and only manage the Orbyn entry.
async fn sync_custom_skin_loader(
    instance_dir: &Path,
    selected: Option<(&Account, &AccountLocalSkin, &[u8])>,
) -> Result<(), String> {
    let root = instance_dir.join("CustomSkinLoader");
    let config_path = root.join("CustomSkinLoader.json");
    let mut config: serde_json::Value = match fs::read(&config_path).await {
        Ok(bytes) => serde_json::from_slice(&bytes)
            .map_err(|e| format!("CustomSkinLoader.json inválido: {e}"))?,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            if selected.is_none() { return Ok(()); }
            serde_json::json!({"loadlist": [{"name": "Mojang", "type": "MojangAPI"}]})
        }
        Err(e) => return Err(format!("No se pudo leer CustomSkinLoader.json: {e}")),
    };
    let list = config.get_mut("loadlist").and_then(|v| v.as_array_mut())
        .ok_or("CustomSkinLoader.json debe contener una lista loadlist.")?;
    list.retain(|entry| entry["name"] != "Orbyn Local");
    if let Some((account, binding, png)) = selected {
        if account.username.is_empty() || !account.username.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') {
            return Err("Nombre de cuenta inválido para la skin local.".to_string());
        }
        // Content-addressed textures invalidate the mod's image cache after each edit.
        use sha2::{Digest, Sha256};
        let file = format!("{}.png", hex::encode(Sha256::digest(png)));
        atomic_write_bytes(&root.join("Orbyn/textures").join(&file), png).await?;
        let model = if binding.skin.model == "slim" { "slim" } else { "default" };
        let profile = serde_json::json!({"username": account.username, "skins": { (model): file }});
        atomic_write_bytes(
            &root.join("Orbyn").join(format!("{}.json", account.username)),
            &serde_json::to_vec_pretty(&profile).map_err(|e| e.to_string())?,
        ).await?;
        list.insert(0, serde_json::json!({
            "name": "Orbyn Local", "type": "CustomSkinAPI", "root": "Orbyn/"
        }));
    }
    atomic_write_bytes(&config_path, &serde_json::to_vec_pretty(&config).map_err(|e| e.to_string())?).await
}

async fn upload_skin_to_mojang(
    client: &reqwest::Client,
    access_token: &str,
    model: &str,
    png_bytes: &[u8],
) -> Result<reqwest::Response, String> {
    let file_part = Part::bytes(png_bytes.to_vec())
        .file_name("skin.png")
        .mime_str("image/png")
        .map_err(|e| format!("Error preparando subida de skin: {e}"))?;

    let form = Form::new()
        .text("variant", model.to_string())
        .part("file", file_part);

    client
        .post("https://api.minecraftservices.com/minecraft/profile/skins")
        .header("Accept", "application/json")
        .bearer_auth(access_token)
        .multipart(form)
        .send()
        .await
        .map_err(|e| format!("Error conectando con Mojang Skins API: {e}"))
}

async fn persist_skin_bytes(
    app: &AppHandle,
    bytes: Vec<u8>,
    name: String,
    model: String,
) -> Result<SavedSkin, String> {
    let valid_model = validate_model(&model)?;
    let clean_png = tokio::task::spawn_blocking(move || normalize_minecraft_skin_png(&bytes, false))
        .await
        .map_err(|e| format!("Error validando PNG: {e}"))??;

    let id = Uuid::new_v4().to_string();
    let dir = skins_storage_dir(app).await?;
    let png_path = dir.join(format!("{id}.png"));
    let json_path = dir.join(format!("{id}.json"));

    atomic_write_bytes(&png_path, &clean_png).await?;

    let clean_name: String = name.trim().chars().take(60).collect();
    let skin = SavedSkin {
        id: id.clone(),
        name: if clean_name.is_empty() {
            "Skin personalizada".to_string()
        } else {
            clean_name
        },
        model: valid_model,
        data_url: format!(
            "data:image/png;base64,{}",
            general_purpose::STANDARD.encode(&clean_png)
        ),
    };

    let meta_json = serde_json::to_string_pretty(&skin)
        .map_err(|e| format!("No se pudieron serializar los metadatos de la skin: {e}"))?;
    if let Err(err) = atomic_write_bytes(&json_path, meta_json.as_bytes()).await {
        let _ = fs::remove_file(&png_path).await;
        return Err(err);
    }

    Ok(skin)
}

#[tauri::command]
pub async fn import_local_skin(
    app: AppHandle,
    source_path: String,
    name: String,
    model: String,
) -> Result<SavedSkin, String> {
    let path = PathBuf::from(&source_path);
    if !path.extension().and_then(|s| s.to_str()).is_some_and(|s| s.eq_ignore_ascii_case("png")) {
        return Err("Selecciona un archivo con extensión .png.".to_string());
    }
    let meta = fs::metadata(&path)
        .await
        .map_err(|e| format!("No se pudo acceder al archivo seleccionado: {e}"))?;
    if !meta.is_file() {
        return Err("La ruta seleccionada no es un archivo.".to_string());
    }
    if meta.len() > MAX_SKIN_BYTES as u64 {
        return Err("El archivo PNG supera el límite de 1 MB.".to_string());
    }

    let bytes = fs::read(&path)
        .await
        .map_err(|e| format!("No se pudo leer el archivo PNG: {e}"))?;

    let fallback_name = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Skin personalizada")
        .to_string();
    let final_name = if name.trim().is_empty() {
        fallback_name
    } else {
        name
    };

    persist_skin_bytes(&app, bytes, final_name, model).await
}

#[tauri::command]
pub async fn download_default_skin(
    app: AppHandle,
    name: String,
    model: String,
) -> Result<SavedSkin, String> {
    let canonical = DEFAULT_SKINS
        .iter()
        .find(|entry| entry.eq_ignore_ascii_case(name.trim()))
        .copied()
        .ok_or_else(|| "Skin predeterminada desconocida.".to_string())?;
    let valid_model = validate_model(&model)?;
    let variant_folder = if valid_model == "slim" {
        "slim"
    } else {
        "wide"
    };
    let url = format!(
        "https://raw.githubusercontent.com/InventivetalentDev/minecraft-assets/1.21.4/assets/minecraft/textures/entity/player/{variant_folder}/{}.png",
        canonical.to_ascii_lowercase()
    );
    let client = hardened_http_client(30)?;
    let bytes = fetch_bytes_limited(&client, &url, ALLOWED_SKIN_HOSTS, MAX_SKIN_BYTES).await?;
    persist_skin_bytes(&app, bytes, canonical.to_string(), valid_model).await
}

#[derive(Debug, Deserialize)]
struct MojangProfileLookup {
    id: String,
    name: String,
}

#[derive(Debug, Deserialize)]
struct MojangSessionProperty {
    name: String,
    value: String,
}

#[derive(Debug, Deserialize)]
struct MojangSessionProfile {
    #[serde(default)]
    properties: Vec<MojangSessionProperty>,
}

/// Importa la skin oficial de cualquier jugador de Minecraft por su nombre de usuario
/// (compatible con jugadores vistos en NameMC) usando la API oficial de Mojang.
#[tauri::command]
pub async fn import_skin_by_username(app: AppHandle, username: String) -> Result<SavedSkin, String> {
    let trimmed = username.trim();
    if trimmed.len() < 3
        || trimmed.len() > 16
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        return Err(
            "El nombre de usuario de Minecraft debe tener entre 3 y 16 caracteres válidos (letras, números o _)."
                .to_string(),
        );
    }

    let client = hardened_http_client(25)?;
    let lookup_url = format!("https://api.mojang.com/users/profiles/minecraft/{trimmed}");
    let lookup_bytes = fetch_bytes_limited(&client, &lookup_url, ALLOWED_SKIN_HOSTS, 64 * 1024)
        .await
        .map_err(|_| format!("No se encontró el jugador «{trimmed}» en Mojang / NameMC."))?;
    let profile: MojangProfileLookup = serde_json::from_slice(&lookup_bytes)
        .map_err(|_| format!("Respuesta inválida al buscar el jugador «{trimmed}»."))?;

    if profile.id.len() != 32 || !profile.id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("UUID de perfil de Minecraft inválido.".to_string());
    }

    let (png_bytes, detected_model) = fetch_profile_skin(&client, &profile.id).await?;
    persist_skin_bytes(&app, png_bytes, profile.name, detected_model).await
}

async fn fetch_profile_skin(client: &reqwest::Client, uuid: &str) -> Result<(Vec<u8>, String), String> {
    let uuid = Uuid::parse_str(uuid).map_err(|_| "UUID de Minecraft inválido.")?;
    let session_url = format!(
        "https://sessionserver.mojang.com/session/minecraft/profile/{}",
        uuid.simple()
    );
    let session_bytes = fetch_bytes_limited(&client, &session_url, ALLOWED_SKIN_HOSTS, 128 * 1024)
        .await
        .map_err(|e| format!("No se pudo consultar la skin de Mojang: {e}"))?;
    let texture = decode_session_skin(&session_bytes)?;
    // Match modern Java's DefaultPlayerSkin selection (UUID.hashCode + floorMod).
    let (url, model) = if let Some(texture) = texture {
        texture
    } else {
        let hash = uuid.as_bytes().chunks_exact(4)
            .fold(0u32, |acc, b| acc ^ u32::from_be_bytes(b.try_into().unwrap()));
        let index = (hash as i32).rem_euclid(18) as usize;
        let names = ["alex", "ari", "efe", "kai", "makena", "noor", "steve", "sunny", "zuri"];
        let model = if index < 9 { "slim" } else { "classic" };
        let folder = if index < 9 { "slim" } else { "wide" };
        (format!("https://raw.githubusercontent.com/InventivetalentDev/minecraft-assets/1.21.4/assets/minecraft/textures/entity/player/{folder}/{}.png", names[index % 9]), model.to_string())
    };
    let png = fetch_bytes_limited(client, &url, ALLOWED_SKIN_HOSTS, MAX_SKIN_BYTES).await?;
    Ok((normalize_minecraft_skin_png(&png, false)?, model))
}

fn decode_session_skin(session_bytes: &[u8]) -> Result<Option<(String, String)>, String> {
    let session: MojangSessionProfile = serde_json::from_slice(session_bytes)
        .map_err(|_| "Perfil de texturas de Mojang inválido.".to_string())?;

    let textures_b64 = session
        .properties
        .into_iter()
        .find(|p| p.name == "textures")
        .map(|p| p.value)
        .ok_or_else(|| "El perfil no contiene la propiedad textures.".to_string())?;

    let decoded = general_purpose::STANDARD
        .decode(textures_b64.trim())
        .map_err(|_| "No se pudo decodificar la textura de Mojang.".to_string())?;
    let tex_json: serde_json::Value = serde_json::from_slice(&decoded)
        .map_err(|_| "JSON de texturas de Mojang inválido.".to_string())?;

    let textures = tex_json.get("textures").and_then(|v| v.as_object())
        .ok_or("El payload de Mojang no contiene textures válidas.")?;
    let Some(skin) = textures.get("SKIN") else { return Ok(None); };
    let raw_skin_url = skin["url"].as_str().ok_or("La textura SKIN no contiene una URL válida.")?;
    let https_skin_url = if let Some(rest) = raw_skin_url.strip_prefix("http://textures.minecraft.net/") {
        format!("https://textures.minecraft.net/{rest}")
    } else {
        raw_skin_url.to_string()
    };

    let detected_model = if tex_json["textures"]["SKIN"]["metadata"]["model"].as_str() == Some("slim") {
        "slim".to_string()
    } else {
        "classic".to_string()
    };

    Ok(Some((https_skin_url, detected_model)))
}

#[tauri::command]
pub async fn list_saved_skins(app: AppHandle) -> Result<Vec<SavedSkin>, String> {
    let dir = skins_storage_dir(&app).await?;
    let mut entries = fs::read_dir(&dir)
        .await
        .map_err(|e| format!("No se pudo listar la galería de skins: {e}"))?;

    let mut skins = Vec::new();
    while let Some(entry) = entries
        .next_entry()
        .await
        .map_err(|e| format!("Error leyendo galería de skins: {e}"))?
    {
        let path = entry.path();
        if path.extension().and_then(|s| s.to_str()) != Some("json") {
            continue;
        }
        let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if validate_skin_uuid(stem).is_err() {
            continue;
        }
        if let Ok(content) = fs::read_to_string(&path).await {
            if let Ok(skin) = serde_json::from_str::<SavedSkin>(&content) {
                if skin.id == stem {
                    skins.push(skin);
                }
            }
        }
    }

    Ok(skins)
}

#[tauri::command]
pub async fn delete_saved_skin(app: AppHandle, skin_id: String) -> Result<(), String> {
    let valid_id = validate_skin_uuid(&skin_id)?;
    let dir = skins_storage_dir(&app).await?;
    let _ = fs::remove_file(dir.join(format!("{valid_id}.png"))).await;
    let _ = fs::remove_file(dir.join(format!("{valid_id}.json"))).await;
    Ok(())
}

/// Aplica una skin guardada (`skin_id`) a una cuenta (`account_id`).
/// - Cuentas Microsoft: normaliza el PNG a RGBA8, sube a `api.minecraftservices.com` (con renovación
///   automática del token ante HTTP 401), persiste el registro local y opcionalmente sincroniza el
///   pack local `OrbynSkin.zip` para servidores No-Premium.
/// - Cuentas Offline (No-Premium): guarda la skin 64x64 RGBA8 y sincroniza automáticamente
///   `resourcepacks/OrbynSkin.zip` + `options.txt` en las instancias instaladas y al lanzar Minecraft.
#[tauri::command]
pub async fn apply_skin(
    app: AppHandle,
    skin_id: String,
    account_id: String,
    model: String,
    offline_provider: Option<String>,
    apply_local_pack: Option<bool>,
) -> Result<ApplySkinResult, String> {
    let _guard = ACCOUNT_SKIN_LOCK.lock().await;
    let valid_skin_id = validate_skin_uuid(&skin_id)?;
    let valid_model = validate_model(&model)?;
    let dir = skins_storage_dir(&app).await?;

    let account = auth::get_account_by_id(&app, &account_id).await?;
    let (mut skin, png_bytes) = match fs::read_to_string(dir.join(format!("{valid_skin_id}.json"))).await {
        Ok(meta_raw) => {
            let skin: SavedSkin = serde_json::from_str(&meta_raw)
                .map_err(|e| format!("Metadatos de skin corruptos: {e}"))?;
            let bytes = fs::read(dir.join(format!("{valid_skin_id}.png"))).await
                .map_err(|_| "No se encontró el PNG de la skin.")?;
            (skin, bytes)
        }
        Err(_) => {
            let (id, binding) = load_account_binding(&app, &account_id).await?
                .filter(|(_, b)| b.skin.id == valid_skin_id)
                .ok_or("La skin seleccionada ya no existe.")?;
            let bytes = load_account_skin_png_bytes(&app, &id, &binding).await?;
            (binding.skin, bytes)
        }
    };
    skin.model = valid_model.clone();

    let bytes_for_upload = png_bytes.clone();
    let clean_upload_png =
        tokio::task::spawn_blocking(move || normalize_minecraft_skin_png(&bytes_for_upload, false))
            .await
            .map_err(|e| format!("Error verificando PNG: {e}"))??;

    let clean_pack_png =
        tokio::task::spawn_blocking(move || normalize_minecraft_skin_png(&png_bytes, true))
            .await
            .map_err(|e| format!("Error preparando PNG 64x64: {e}"))??;

    let norm_acc_id = normalize_account_uuid(&account.id)?;

    match account.kind {
        AccountKind::Microsoft => {
            let client = hardened_http_client(30)?;
            let mut access_token = auth::get_valid_minecraft_token(&account.id).await?;
            let mut resp =
                upload_skin_to_mojang(&client, &access_token, &valid_model, &clean_upload_png)
                    .await?;

            // Si el token caducó o fue revocado antes de tiempo, renovar y reintentar una vez
            if resp.status().as_u16() == 401 {
                access_token = auth::force_refresh_minecraft_token(&account.id).await?;
                resp =
                    upload_skin_to_mojang(&client, &access_token, &valid_model, &clean_upload_png)
                        .await?;
            }

            if !resp.status().is_success() {
                let status = resp.status();
                let detail = redact_sensitive_log(&resp.text().await.unwrap_or_default(), &[]);
                if status.as_u16() == 429 {
                    return Err("Mojang ha limitado las subidas de skins. Espera unos minutos antes de volver a intentarlo.".to_string());
                }
                if status.as_u16() == 403 {
                    return Err("Minecraft no permite cambiar la skin de esta cuenta. Comprueba la licencia de Java Edition y las restricciones del perfil.".to_string());
                }
                if status.as_u16() == 401 {
                    return Err(
                        "Tu sesión de Microsoft caducó y Mojang rechazó la subida (HTTP 401). Vuelve a iniciar sesión en Cuentas."
                            .to_string(),
                    );
                }
                return Err(format!(
                    "Mojang rechazó la skin (HTTP {status}): {}",
                    detail.chars().take(300).collect::<String>()
                ));
            }

            let enable_local_pack = apply_local_pack.unwrap_or(false);
            skin.data_url = format!(
                "data:image/png;base64,{}",
                general_purpose::STANDARD.encode(&clean_upload_png)
            );
            let binding = AccountLocalSkin {
                skin,
                provider: "mojang".to_string(),
                java_arguments: Vec::new(),
                apply_local_pack: enable_local_pack,
            };

            let acc_png_path = dir.join(format!("account-{norm_acc_id}.png"));
            let acc_json_path = dir.join(format!("account-{norm_acc_id}.json"));
            atomic_write_bytes(&acc_png_path, &clean_pack_png).await?;
            let payload = serde_json::to_string_pretty(&binding)
                .map_err(|e| format!("No se pudo guardar registro de skin Microsoft: {e}"))?;
            atomic_write_bytes(&acc_json_path, payload.as_bytes()).await?;

            let synced_count = sync_all_installed_instances_skin_pack(&app, &account).await;
            let message = if enable_local_pack {
                if synced_count > 0 {
                    format!(
                        "Skin subida a Microsoft; textura local preparada en {synced_count} instancia(s). El paquete solo reemplaza skins predeterminadas en tu cliente. Reinicia Minecraft para verla."
                    )
                } else {
                    "Skin subida a Microsoft. El paquete local se preparará al iniciar Minecraft.".to_string()
                }
            } else {
                "Skin subida a tu cuenta oficial de Microsoft. Reinicia Minecraft (o reconecta al servidor) para verla en el juego.".to_string()
            };

            Ok(ApplySkinResult {
                message,
                java_arguments: Vec::new(),
                binding,
            })
        }
        AccountKind::Offline => {
            let provider = offline_provider.unwrap_or_default();
            let provider_url = match provider.as_str() {
                "" => None,
                "ely" => Some("https://authserver.ely.by"),
                "littleskin" => Some("https://littleskin.cn/api/yggdrasil"),
                _ => return Err("Proveedor externo de skins no admitido.".to_string()),
            };

            let app_data = app
                .path()
                .app_data_dir()
                .map_err(|e| format!("No se pudo resolver app_data_dir: {e}"))?;
            let java_arguments = match provider_url {
                Some(url) => vec![format!(
                    "-javaagent:{}={url}",
                    app_data
                        .join("agents")
                        .join("authlib-injector.jar")
                        .display()
                )],
                None => Vec::new(),
            };

            skin.data_url = format!(
                "data:image/png;base64,{}",
                general_purpose::STANDARD.encode(&clean_upload_png)
            );
            let binding = AccountLocalSkin {
                skin,
                provider: provider.clone(),
                java_arguments: java_arguments.clone(),
                apply_local_pack: true,
            };

            let acc_png_path = dir.join(format!("account-{norm_acc_id}.png"));
            let acc_json_path = dir.join(format!("account-{norm_acc_id}.json"));
            atomic_write_bytes(&acc_png_path, &clean_pack_png).await?;
            let payload = serde_json::to_string_pretty(&binding)
                .map_err(|e| format!("No se pudo guardar asignación local: {e}"))?;
            atomic_write_bytes(&acc_json_path, payload.as_bytes()).await?;

            let synced_count = sync_all_installed_instances_skin_pack(&app, &account).await;
            let message = if synced_count > 0 {
                format!(
                    "Skin local preparada en {synced_count} instancia(s). OrbynSkin.zip reemplaza texturas predeterminadas; CustomSkinLoader respeta el modelo de brazos. Reinicia Minecraft para aplicar todos los cambios."
                )
            } else {
                "Skin aplicada al perfil local. Se activará automáticamente en Minecraft al iniciar tu instancia.".to_string()
            };

            Ok(ApplySkinResult {
                message,
                java_arguments,
                binding,
            })
        }
    }
}

#[tauri::command]
pub async fn get_account_local_skin(
    app: AppHandle,
    account_id: String,
) -> Result<Option<AccountLocalSkin>, String> {
    let binding = load_account_binding(&app, &account_id).await?;
    Ok(binding.map(|(_, data)| data))
}

#[tauri::command]
pub async fn get_account_skin(app: AppHandle, account_id: String) -> Result<Option<AccountLocalSkin>, String> {
    let _guard = ACCOUNT_SKIN_LOCK.lock().await;
    let account = auth::get_account_by_id(&app, &account_id).await?;
    let cached = load_account_binding(&app, &account_id).await?.map(|(_, b)| b);
    if account.kind == AccountKind::Offline {
        return Ok(cached);
    }
    let client = hardened_http_client(25)?;
    let (bytes, model) = fetch_profile_skin(&client, &account.id).await?;
    let binding = AccountLocalSkin {
        skin: SavedSkin {
            id: Uuid::new_v4().to_string(),
            name: account.username,
            model,
            data_url: format!("data:image/png;base64,{}", general_purpose::STANDARD.encode(&bytes)),
        },
        provider: "mojang".to_string(),
        java_arguments: Vec::new(),
        apply_local_pack: cached.as_ref().is_some_and(|b| b.apply_local_pack),
    };
    // Keep remote snapshots distinct from gallery entries, whose image may differ.
    let dir = skins_storage_dir(&app).await?;
    let id = normalize_account_uuid(&account.id)?;
    atomic_write_bytes(&dir.join(format!("account-{id}.png")), &bytes).await?;
    atomic_write_bytes(
        &dir.join(format!("account-{id}.json")),
        &serde_json::to_vec_pretty(&binding).map_err(|e| e.to_string())?,
    ).await?;
    Ok(Some(binding))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn png(width: u32, height: u32) -> Vec<u8> {
        let mut out = Cursor::new(Vec::new());
        DynamicImage::ImageRgba8(RgbaImage::from_pixel(width, height, image::Rgba([10, 20, 30, 255])))
            .write_to(&mut out, ImageFormat::Png).unwrap();
        out.into_inner()
    }

    #[test]
    fn validates_real_png_and_exact_dimensions() {
        for height in [32, 64] {
            let normalized = normalize_minecraft_skin_png(&png(64, height), false).unwrap();
            assert_eq!(image::load_from_memory(&normalized).unwrap().dimensions(), (64, height));
        }
        assert!(normalize_minecraft_skin_png(&png(128, 128), false).is_err());
        assert!(normalize_minecraft_skin_png(b"not a png", false).is_err());
        let valid = png(64, 64);
        assert!(normalize_minecraft_skin_png(&valid[..30], false).is_err());
        let mut bomb = valid.clone();
        bomb[16..20].copy_from_slice(&u32::MAX.to_be_bytes());
        assert!(normalize_minecraft_skin_png(&bomb, false).is_err());
        let legacy = normalize_minecraft_skin_png(&png(64, 32), true).unwrap();
        let image = image::load_from_memory(&legacy).unwrap().to_rgba8();
        assert_eq!(image.dimensions(), (64, 64));
        assert_eq!(image.get_pixel(20, 52).0, [10, 20, 30, 255]);
    }

    fn session(textures: serde_json::Value) -> Vec<u8> {
        serde_json::to_vec(&serde_json::json!({"properties": [{
            "name": "textures",
            "value": general_purpose::STANDARD.encode(serde_json::to_vec(&textures).unwrap())
        }]})).unwrap()
    }

    #[test]
    fn decodes_mojang_models_and_default_skin() {
        let payload = session(serde_json::json!({"textures": {"SKIN": {
            "url": "http://textures.minecraft.net/texture/test", "metadata": {"model": "slim"}
        }}}));
        assert_eq!(decode_session_skin(&payload).unwrap(), Some((
            "https://textures.minecraft.net/texture/test".into(), "slim".into()
        )));
        let payload = session(serde_json::json!({"textures": {"SKIN": {"url": "https://textures.minecraft.net/texture/test"}}}));
        assert_eq!(decode_session_skin(&payload).unwrap().unwrap().1, "classic");
        assert!(decode_session_skin(&session(serde_json::json!({"textures": {}}))).unwrap().is_none());
        assert!(decode_session_skin(br#"{"properties":[{"name":"textures","value":"!!!"}]}"#).is_err());
        assert!(decode_session_skin(&session(serde_json::json!({"textures": {"SKIN": {}}}))).is_err());
    }

    #[test]
    fn pack_contains_legacy_and_modern_textures_and_preserves_user_packs() {
        let bytes = build_skin_resource_pack_zip("1.21.4", &png(64, 64)).unwrap();
        let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        for path in [
            "pack.mcmeta", "assets/minecraft/textures/entity/steve.png",
            "assets/minecraft/textures/entity/player/slim/alex.png",
            "assets/minecraft/textures/entity/player/wide/ari.png",
        ] {
            assert!(zip.by_name(path).is_ok(), "{path}");
        }
        let enabled = update_json_pack_array(r#"["vanilla","file/MyPack.zip","OrbynSkin.zip"]"#, "file/OrbynSkin.zip", true, true);
        assert_eq!(enabled, r#"["vanilla","file/MyPack.zip","file/OrbynSkin.zip"]"#);
        assert_eq!(update_json_pack_array(&enabled, "file/OrbynSkin.zip", false, true), r#"["vanilla","file/MyPack.zip"]"#);
    }

    #[tokio::test]
    async fn custom_skin_loader_preserves_providers_and_removes_override() {
        let dir = std::env::temp_dir().join(format!("orbyn-skin-test-{}", Uuid::new_v4()));
        let config = dir.join("CustomSkinLoader/CustomSkinLoader.json");
        atomic_write_bytes(&config, br#"{"loadlist":[{"name":"Existing","type":"MojangAPI"}],"enableCape":false}"#).await.unwrap();
        let account = Account { id: Uuid::new_v4().to_string(), username: "Player_1".into(), kind: AccountKind::Offline, created_at: 0 };
        let binding = AccountLocalSkin {
            skin: SavedSkin { id: Uuid::new_v4().to_string(), name: "Test".into(), model: "slim".into(), data_url: String::new() },
            provider: String::new(), java_arguments: Vec::new(), apply_local_pack: true,
        };
        sync_custom_skin_loader(&dir, Some((&account, &binding, &png(64, 64)))).await.unwrap();
        let updated: serde_json::Value = serde_json::from_slice(&fs::read(&config).await.unwrap()).unwrap();
        assert_eq!(updated["loadlist"][0]["name"], "Orbyn Local");
        assert_eq!(updated["loadlist"][1]["name"], "Existing");
        assert_eq!(updated["enableCape"], false);
        let profile: serde_json::Value = serde_json::from_slice(&fs::read(dir.join("CustomSkinLoader/Orbyn/Player_1.json")).await.unwrap()).unwrap();
        assert!(profile["skins"]["slim"].as_str().unwrap().ends_with(".png"));
        sync_custom_skin_loader(&dir, None).await.unwrap();
        let updated: serde_json::Value = serde_json::from_slice(&fs::read(&config).await.unwrap()).unwrap();
        assert_eq!(updated["loadlist"].as_array().unwrap().len(), 1);
        assert_eq!(updated["loadlist"][0]["name"], "Existing");
        fs::remove_dir_all(dir).await.unwrap();
    }
}

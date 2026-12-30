use std::io::Cursor;

use base64::{engine::general_purpose, Engine as _};
use image::{DynamicImage, GenericImageView, ImageFormat, Rgba, RgbaImage};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::security::{fetch_bytes_limited, hardened_http_client, ALLOWED_SKIN_HOSTS};

const MAX_SKIN_BYTES: usize = 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MinecraftPlayerProfile {
    pub username: String,
    pub uuid: Option<String>,
    pub official: bool,
    pub skin_model: String,
    pub avatar_data_url: Option<String>,
}

#[derive(Debug, Deserialize)]
struct MojangLookup {
    id: String,
    name: String,
}

#[derive(Debug, Deserialize)]
struct MojangProp {
    name: String,
    value: String,
}

#[derive(Debug, Deserialize)]
struct MojangSession {
    #[serde(default)]
    properties: Vec<MojangProp>,
}

fn blend_rgba(base: Rgba<u8>, top: Rgba<u8>) -> Rgba<u8> {
    let alpha = top[3] as u32;
    if alpha == 0 {
        return base;
    }
    if alpha == 255 {
        return top;
    }
    let inv = 255 - alpha;
    let r = ((top[0] as u32 * alpha + base[0] as u32 * inv) / 255) as u8;
    let g = ((top[1] as u32 * alpha + base[1] as u32 * inv) / 255) as u8;
    let b = ((top[2] as u32 * alpha + base[2] as u32 * inv) / 255) as u8;
    Rgba([r, g, b, 255])
}

/// Extrae la cabeza 8x8 + capa sombrero (8x8) de una skin PNG oficial y la escala
/// limpiamente a 64x64 sin desenfoque (pixel-perfect).
fn render_skin_head_64x64(png_bytes: &[u8]) -> Result<Vec<u8>, String> {
    if png_bytes.len() < 24 || &png_bytes[0..8] != b"\x89PNG\r\n\x1a\n" {
        return Err("PNG de skin inválido.".to_string());
    }
    let decoded = image::load_from_memory_with_format(png_bytes, ImageFormat::Png)
        .map_err(|_| "No se pudo decodificar la skin PNG.".to_string())?;
    let (w, h) = decoded.dimensions();
    if w < 64 || h < 32 {
        return Err("Dimensiones de skin inválidas.".to_string());
    }
    let rgba = decoded.to_rgba8();

    let mut head_8x8 = [[Rgba([0, 0, 0, 255]); 8]; 8];
    for y in 0..8u32 {
        for x in 0..8u32 {
            let base = *rgba.get_pixel(8 + x, 8 + y);
            let hat = *rgba.get_pixel(40 + x, 8 + y);
            let opaque_base = Rgba([base[0], base[1], base[2], 255]);
            head_8x8[y as usize][x as usize] = blend_rgba(opaque_base, hat);
        }
    }

    let mut scaled = RgbaImage::new(64, 64);
    for sy in 0..8u32 {
        for sx in 0..8u32 {
            let px = head_8x8[sy as usize][sx as usize];
            for dy in 0..8u32 {
                for dx in 0..8u32 {
                    scaled.put_pixel(sx * 8 + dx, sy * 8 + dy, px);
                }
            }
        }
    }

    let mut out = Cursor::new(Vec::new());
    DynamicImage::ImageRgba8(scaled)
        .write_to(&mut out, ImageFormat::Png)
        .map_err(|e| format!("Error generando avatar 64x64: {e}"))?;
    Ok(out.into_inner())
}

/// Consulta el perfil oficial de un jugador de Minecraft en Mojang y devuelve su avatar 64x64
/// (cabeza + 2ª capa). Si el jugador es No-Premium / no registrado en Mojang, devuelve un perfil
/// local válido (`official: false`) sin fallar.
#[tauri::command]
pub async fn lookup_minecraft_player(username: String) -> Result<MinecraftPlayerProfile, String> {
    let trimmed = username.trim();
    if trimmed.len() < 3
        || trimmed.len() > 16
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_')
    {
        return Err(
            "El nombre de jugador debe tener entre 3 y 16 caracteres (letras, números o _)."
                .to_string(),
        );
    }

    let client = hardened_http_client(15)?;
    let lookup_url = format!("https://api.mojang.com/users/profiles/minecraft/{trimmed}");
    let Ok(lookup_bytes) =
        fetch_bytes_limited(&client, &lookup_url, ALLOWED_SKIN_HOSTS, 64 * 1024).await
    else {
        return Ok(MinecraftPlayerProfile {
            username: trimmed.to_string(),
            uuid: None,
            official: false,
            skin_model: "classic".to_string(),
            avatar_data_url: None,
        });
    };

    let Ok(profile) = serde_json::from_slice::<MojangLookup>(&lookup_bytes) else {
        return Ok(MinecraftPlayerProfile {
            username: trimmed.to_string(),
            uuid: None,
            official: false,
            skin_model: "classic".to_string(),
            avatar_data_url: None,
        });
    };

    if profile.id.len() != 32 || !profile.id.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Ok(MinecraftPlayerProfile {
            username: trimmed.to_string(),
            uuid: None,
            official: false,
            skin_model: "classic".to_string(),
            avatar_data_url: None,
        });
    }

    let formatted_uuid = Uuid::parse_str(&profile.id)
        .map(|u| u.hyphenated().to_string())
        .unwrap_or_else(|_| profile.id.clone());

    let mut skin_model = "classic".to_string();
    let mut avatar_data_url: Option<String> = None;

    let session_url = format!(
        "https://sessionserver.mojang.com/session/minecraft/profile/{}",
        profile.id
    );
    if let Ok(session_bytes) =
        fetch_bytes_limited(&client, &session_url, ALLOWED_SKIN_HOSTS, 128 * 1024).await
    {
        if let Ok(session) = serde_json::from_slice::<MojangSession>(&session_bytes) {
            if let Some(tex_b64) = session
                .properties
                .into_iter()
                .find(|p| p.name == "textures")
                .map(|p| p.value)
            {
                if let Ok(decoded) = general_purpose::STANDARD.decode(tex_b64.trim()) {
                    if let Ok(tex_json) = serde_json::from_slice::<serde_json::Value>(&decoded) {
                        if tex_json["textures"]["SKIN"]["metadata"]["model"].as_str()
                            == Some("slim")
                        {
                            skin_model = "slim".to_string();
                        }
                        if let Some(raw_url) = tex_json["textures"]["SKIN"]["url"].as_str() {
                            let https_url = if let Some(rest) =
                                raw_url.strip_prefix("http://textures.minecraft.net/")
                            {
                                format!("https://textures.minecraft.net/{rest}")
                            } else {
                                raw_url.to_string()
                            };
                            if let Ok(png_bytes) = fetch_bytes_limited(
                                &client,
                                &https_url,
                                ALLOWED_SKIN_HOSTS,
                                MAX_SKIN_BYTES,
                            )
                            .await
                            {
                                if let Ok(Ok(head_png)) = tokio::task::spawn_blocking(move || {
                                    render_skin_head_64x64(&png_bytes)
                                })
                                .await
                                {
                                    avatar_data_url = Some(format!(
                                        "data:image/png;base64,{}",
                                        general_purpose::STANDARD.encode(&head_png)
                                    ));
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    Ok(MinecraftPlayerProfile {
        username: profile.name,
        uuid: Some(formatted_uuid),
        official: true,
        skin_model,
        avatar_data_url,
    })
}

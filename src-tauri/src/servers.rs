use std::path::Path;
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};
use tauri::AppHandle;
use tokio::fs;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;
use tokio::time::timeout;

use crate::instances;
use crate::security::{
    atomic_write_bytes, hardened_http_client, validate_https_url, ALLOWED_DNS_HOSTS,
};

const MAX_SERVERS_DAT_BYTES: usize = 2 * 1024 * 1024;
const MAX_NBT_DEPTH: u8 = 16;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerStatus {
    pub online: bool,
    pub players: Option<u32>,
    pub max_players: Option<u32>,
    pub latency: Option<u64>,
    pub version_name: Option<String>,
    pub motd: Option<String>,
    pub favicon: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ParsedServerAddress {
    pub host: String,
    pub port: u16,
    pub explicit_port: bool,
    pub display_address: String,
}

fn strip_mc_formatting(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut chars = input.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '§' {
            let _ = chars.next();
            continue;
        }
        if c == '\n' || c == '\r' {
            out.push(' ');
            continue;
        }
        out.push(c);
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn extract_motd_text(val: &serde_json::Value, depth: u8) -> String {
    if depth > 6 {
        return String::new();
    }
    if let Some(s) = val.as_str() {
        return s.to_string();
    }
    if let Some(arr) = val.as_array() {
        return arr
            .iter()
            .map(|v| extract_motd_text(v, depth + 1))
            .collect::<Vec<_>>()
            .join("");
    }
    if let Some(obj) = val.as_object() {
        let mut buf = String::new();
        if let Some(t) = obj.get("text").and_then(|v| v.as_str()) {
            buf.push_str(t);
        }
        if let Some(extra) = obj.get("extra") {
            buf.push_str(&extract_motd_text(extra, depth + 1));
        }
        return buf;
    }
    String::new()
}

fn sanitize_server_favicon(raw: Option<&str>) -> Option<String> {
    let s = raw?.trim();
    if !s.starts_with("data:image/png;base64,") || s.len() > 65_536 {
        return None;
    }
    let clean: String = s.chars().filter(|c| !c.is_whitespace()).collect();
    Some(clean)
}

fn encode_varint(mut value: i32) -> Vec<u8> {
    let mut out = Vec::with_capacity(5);
    loop {
        let mut byte = (value & 0x7F) as u8;
        value = ((value as u32) >> 7) as i32;
        if value != 0 {
            byte |= 0x80;
        }
        out.push(byte);
        if value == 0 {
            break;
        }
    }
    out
}

fn decode_varint(bytes: &[u8], offset: usize) -> Result<Option<(i32, usize)>, String> {
    let mut value: i32 = 0;
    for i in 0..5 {
        let idx = offset + i;
        if idx >= bytes.len() {
            return Ok(None);
        }
        let byte = bytes[idx];
        value |= ((byte & 0x7F) as i32) << (7 * i);
        if (byte & 0x80) == 0 {
            return Ok(Some((value, i + 1)));
        }
    }
    Err("VarInt inválido".to_string())
}

/// Valida y parsea una dirección de servidor Minecraft preservando si el usuario especificó puerto
/// (esencial para que Minecraft resuelva registros DNS SRV como los de Aternos y grandes networks).
pub fn parse_server_address(address: &str) -> Result<ParsedServerAddress, String> {
    let trimmed = address.trim();
    if trimmed.is_empty()
        || trimmed.len() > 253
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b':' | b'-' | b'[' | b']'))
    {
        return Err("Dirección de servidor inválida.".to_string());
    }

    let parsed = url::Url::parse(&format!("tcp://{trimmed}"))
        .map_err(|_| "Formato de dirección de servidor inválido.".to_string())?;
    let host = parsed
        .host_str()
        .ok_or("Host de servidor ausente.")?
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_string();
    let explicit_port = parsed.port().is_some();
    let port = parsed.port().unwrap_or(25565);
    if port == 0 {
        return Err("Puerto de servidor inválido.".to_string());
    }
    if let Ok(ip) = host.parse::<std::net::IpAddr>() {
        let forbidden = match ip {
            std::net::IpAddr::V4(v4) => v4.is_link_local() || v4.is_unspecified() || v4.is_multicast(),
            std::net::IpAddr::V6(v6) => {
                v6.is_unspecified()
                    || v6.is_multicast()
                    || (v6.segments()[0] & 0xffc0) == 0xfe80
            }
        };
        if forbidden {
            return Err("Dirección IP de red reservada no permitida.".to_string());
        }
    }

    let host_formatted = if host.contains(':') {
        format!("[{host}]")
    } else {
        host.clone()
    };
    let display_address = if explicit_port {
        format!("{host_formatted}:{port}")
    } else {
        host_formatted
    };

    Ok(ParsedServerAddress {
        host,
        port,
        explicit_port,
        display_address,
    })
}

// ============================================================================
// Lector/escritor seguro del formato NBT sin comprimir `servers.dat` de Minecraft
// ============================================================================

#[derive(Debug, Clone)]
struct DatServerEntry {
    name: String,
    ip: String,
    icon: Option<String>,
    accept_textures: Option<u8>,
    hidden: Option<u8>,
}

struct NbtReader<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> NbtReader<'a> {
    fn new(data: &'a [u8]) -> Self {
        Self { data, pos: 0 }
    }

    fn read_u8(&mut self) -> Option<u8> {
        let b = *self.data.get(self.pos)?;
        self.pos += 1;
        Some(b)
    }

    fn read_u16(&mut self) -> Option<u16> {
        let slice = self.data.get(self.pos..self.pos + 2)?;
        self.pos += 2;
        Some(u16::from_be_bytes([slice[0], slice[1]]))
    }

    fn read_i32(&mut self) -> Option<i32> {
        let slice = self.data.get(self.pos..self.pos + 4)?;
        self.pos += 4;
        Some(i32::from_be_bytes([slice[0], slice[1], slice[2], slice[3]]))
    }

    fn read_bytes(&mut self, len: usize) -> Option<&'a [u8]> {
        let end = self.pos.checked_add(len)?;
        let slice = self.data.get(self.pos..end)?;
        self.pos = end;
        Some(slice)
    }

    fn read_string(&mut self) -> Option<String> {
        let len = self.read_u16()? as usize;
        let raw = self.read_bytes(len)?;
        Some(String::from_utf8_lossy(raw).into_owned())
    }

    fn skip_payload(&mut self, tag_type: u8, depth: u8) -> Option<()> {
        if depth > MAX_NBT_DEPTH {
            return None;
        }
        match tag_type {
            0 => Some(()),
            1 => {
                self.read_bytes(1)?;
                Some(())
            }
            2 => {
                self.read_bytes(2)?;
                Some(())
            }
            3 | 5 => {
                self.read_bytes(4)?;
                Some(())
            }
            4 | 6 => {
                self.read_bytes(8)?;
                Some(())
            }
            7 => {
                let len = usize::try_from(self.read_i32()?).ok()?;
                self.read_bytes(len)?;
                Some(())
            }
            8 => {
                let len = self.read_u16()? as usize;
                self.read_bytes(len)?;
                Some(())
            }
            9 => {
                let elem_type = self.read_u8()?;
                let count = usize::try_from(self.read_i32()?).ok()?;
                if count > 4096 {
                    return None;
                }
                for _ in 0..count {
                    self.skip_payload(elem_type, depth + 1)?;
                }
                Some(())
            }
            10 => {
                loop {
                    let child_type = self.read_u8()?;
                    if child_type == 0 {
                        break;
                    }
                    let _ = self.read_string()?;
                    self.skip_payload(child_type, depth + 1)?;
                }
                Some(())
            }
            11 => {
                let count = usize::try_from(self.read_i32()?).ok()?;
                let byte_len = count.checked_mul(4)?;
                self.read_bytes(byte_len)?;
                Some(())
            }
            12 => {
                let count = usize::try_from(self.read_i32()?).ok()?;
                let byte_len = count.checked_mul(8)?;
                self.read_bytes(byte_len)?;
                Some(())
            }
            _ => None,
        }
    }

    fn read_server_compound(&mut self) -> Option<DatServerEntry> {
        let mut name = String::new();
        let mut ip = String::new();
        let mut icon = None;
        let mut accept_textures = None;
        let mut hidden = None;

        loop {
            let tag_type = self.read_u8()?;
            if tag_type == 0 {
                break;
            }
            let key = self.read_string()?;
            match (key.as_str(), tag_type) {
                ("name", 8) => name = self.read_string()?,
                ("ip", 8) => ip = self.read_string()?,
                ("icon", 8) => icon = Some(self.read_string()?),
                ("acceptTextures", 1) => accept_textures = Some(self.read_u8()?),
                ("hidden", 1) => hidden = Some(self.read_u8()?),
                _ => self.skip_payload(tag_type, 1)?,
            }
        }

        if ip.trim().is_empty() {
            return None;
        }
        Some(DatServerEntry {
            name: if name.trim().is_empty() {
                ip.clone()
            } else {
                name
            },
            ip,
            icon,
            accept_textures,
            hidden,
        })
    }
}

fn parse_servers_dat(bytes: &[u8]) -> Vec<DatServerEntry> {
    if bytes.is_empty() || bytes.len() > MAX_SERVERS_DAT_BYTES {
        return Vec::new();
    }
    let mut r = NbtReader::new(bytes);
    if r.read_u8() != Some(10) {
        return Vec::new();
    }
    if r.read_string().is_none() {
        return Vec::new();
    }

    let mut servers = Vec::new();
    loop {
        let Some(tag_type) = r.read_u8() else {
            break;
        };
        if tag_type == 0 {
            break;
        }
        let Some(key) = r.read_string() else {
            break;
        };
        if key == "servers" && tag_type == 9 {
            let Some(elem_type) = r.read_u8() else {
                break;
            };
            let Some(count_i32) = r.read_i32() else {
                break;
            };
            let Ok(count) = usize::try_from(count_i32) else {
                break;
            };
            if elem_type == 10 && count <= 512 {
                for _ in 0..count {
                    if let Some(entry) = r.read_server_compound() {
                        servers.push(entry);
                    }
                }
            }
            break;
        } else if r.skip_payload(tag_type, 1).is_none() {
            break;
        }
    }

    servers
}

fn push_nbt_string(buf: &mut Vec<u8>, s: &str) {
    let raw = s.as_bytes();
    let clamped_len = raw.len().min(u16::MAX as usize);
    buf.extend_from_slice(&(clamped_len as u16).to_be_bytes());
    buf.extend_from_slice(&raw[..clamped_len]);
}

fn encode_servers_dat(entries: &[DatServerEntry]) -> Vec<u8> {
    let mut out = Vec::with_capacity(256 + entries.len() * 64);
    // TAG_Compound raíz ("")
    out.push(10);
    push_nbt_string(&mut out, "");

    // TAG_List("servers") de TAG_Compound
    out.push(9);
    push_nbt_string(&mut out, "servers");
    out.push(10);
    out.extend_from_slice(&(entries.len() as i32).to_be_bytes());

    for entry in entries {
        out.push(8);
        push_nbt_string(&mut out, "ip");
        push_nbt_string(&mut out, &entry.ip);

        out.push(8);
        push_nbt_string(&mut out, "name");
        push_nbt_string(&mut out, &entry.name);

        if let Some(ref icon) = entry.icon {
            out.push(8);
            push_nbt_string(&mut out, "icon");
            push_nbt_string(&mut out, icon);
        }
        if let Some(accept) = entry.accept_textures {
            out.push(1);
            push_nbt_string(&mut out, "acceptTextures");
            out.push(accept);
        }
        if let Some(hidden) = entry.hidden {
            out.push(1);
            push_nbt_string(&mut out, "hidden");
            out.push(hidden);
        }
        // TAG_End del elemento
        out.push(0);
    }

    // TAG_End de la raíz
    out.push(0);
    out
}

/// Añade o actualiza un servidor en `<instancia>/servers.dat` preservando la lista existente.
pub async fn upsert_server_in_instance_dir(
    instance_dir: &Path,
    server_name: &str,
    server_address: &str,
) -> Result<(), String> {
    let parsed = parse_server_address(server_address)?;
    let clean_name = server_name.trim();
    let display_name = if clean_name.is_empty() {
        parsed.display_address.clone()
    } else {
        clean_name.chars().take(64).collect()
    };

    let dat_path = instance_dir.join("servers.dat");
    let mut entries = if fs::try_exists(&dat_path).await.unwrap_or(false) {
        match fs::read(&dat_path).await {
            Ok(bytes) => parse_servers_dat(&bytes),
            Err(_) => Vec::new(),
        }
    } else {
        Vec::new()
    };

    if let Some(existing) = entries
        .iter_mut()
        .find(|e| e.ip.eq_ignore_ascii_case(&parsed.display_address))
    {
        if existing.name.trim().is_empty() {
            existing.name = display_name;
        }
    } else {
        entries.insert(
            0,
            DatServerEntry {
                name: display_name,
                ip: parsed.display_address,
                icon: None,
                accept_textures: Some(1),
                hidden: None,
            },
        );
    }

    let encoded = encode_servers_dat(&entries);
    atomic_write_bytes(&dat_path, &encoded).await
}

#[tauri::command]
pub async fn add_server_to_instance(
    app: AppHandle,
    instance_id: String,
    name: String,
    address: String,
) -> Result<(), String> {
    let dir = instances::instance_dir(&app, &instance_id)?;
    if !fs::try_exists(dir.join("instance.json"))
        .await
        .unwrap_or(false)
    {
        return Err("La instancia seleccionada no existe en disco.".to_string());
    }
    upsert_server_in_instance_dir(&dir, &name, &address).await
}

fn is_forbidden_ip(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => {
            v4.is_link_local() || v4.is_unspecified() || v4.is_multicast()
        }
        std::net::IpAddr::V6(v6) => {
            v6.is_unspecified()
                || v6.is_multicast()
                || (v6.segments()[0] & 0xffc0) == 0xfe80
        }
    }
}

/// Resuelve registros DNS SRV `_minecraft._tcp.<host>` mediante Cloudflare DoH (solo para dominios
/// sin puerto explícito, indispensable para servidores Aternos y grandes networks con puertos dinámicos).
async fn resolve_minecraft_srv(host: &str) -> Option<(String, u16)> {
    if host.parse::<std::net::IpAddr>().is_ok()
        || !host.contains('.')
        || host.len() > 220
        || host.eq_ignore_ascii_case("localhost")
    {
        return None;
    }

    let url = format!(
        "https://cloudflare-dns.com/dns-query?name=_minecraft._tcp.{host}&type=SRV"
    );
    if validate_https_url(&url, ALLOWED_DNS_HOSTS).is_err() {
        return None;
    }

    let client = hardened_http_client(3).ok()?;
    let resp = timeout(
        Duration::from_millis(1600),
        client
            .get(&url)
            .header("Accept", "application/dns-json")
            .send(),
    )
    .await
    .ok()?
    .ok()?;

    if !resp.status().is_success() {
        return None;
    }

    let body = timeout(Duration::from_millis(1000), resp.bytes())
        .await
        .ok()?
        .ok()?;
    if body.len() > 32 * 1024 {
        return None;
    }

    let json: serde_json::Value = serde_json::from_slice(&body).ok()?;
    let answers = json.get("Answer")?.as_array()?;

    let mut best: Option<(u16, String, u16)> = None;
    for ans in answers {
        if ans.get("type").and_then(|v| v.as_u64()) != Some(33) {
            continue;
        }
        let Some(data) = ans.get("data").and_then(|v| v.as_str()) else {
            continue;
        };
        let parts: Vec<&str> = data.split_whitespace().collect();
        if parts.len() < 4 {
            continue;
        }
        let Ok(priority) = parts[0].parse::<u16>() else {
            continue;
        };
        let Ok(port) = parts[2].parse::<u16>() else {
            continue;
        };
        if port == 0 {
            continue;
        }
        let target = parts[3].trim_end_matches('.');
        if target.is_empty()
            || target.len() > 253
            || !target
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-'))
        {
            continue;
        }
        if let Ok(ip) = target.parse::<std::net::IpAddr>() {
            if is_forbidden_ip(ip) {
                continue;
            }
        }
        let replace = match &best {
            None => true,
            Some((best_prio, _, _)) => priority < *best_prio,
        };
        if replace {
            best = Some((priority, target.to_string(), port));
        }
    }

    best.map(|(_, target, port)| (target, port))
}

#[tauri::command]
pub async fn ping_minecraft_server(address: String) -> Result<ServerStatus, String> {
    let parsed = parse_server_address(&address)?;
    let handshake_host = parsed.host.clone();
    let (connect_host, connect_port) = if !parsed.explicit_port {
        resolve_minecraft_srv(&parsed.host)
            .await
            .unwrap_or((parsed.host.clone(), parsed.port))
    } else {
        (parsed.host.clone(), parsed.port)
    };
    let started = Instant::now();

    let res = timeout(Duration::from_millis(4500), async {
        let mut stream = TcpStream::connect((connect_host.as_str(), connect_port))
            .await
            .map_err(|e| e.to_string())?;

        // Paquete Handshake SLP (Packet ID 0x00, Protocol -1, host original, puerto, next state = 1)
        let mut handshake = Vec::new();
        handshake.extend(encode_varint(0));
        handshake.extend(encode_varint(-1));
        handshake.extend(encode_varint(handshake_host.len() as i32));
        handshake.extend(handshake_host.as_bytes());
        handshake.extend(connect_port.to_be_bytes());
        handshake.extend(encode_varint(1));

        let mut payload = Vec::new();
        payload.extend(encode_varint(handshake.len() as i32));
        payload.extend(handshake);
        // Paquete Status Request (length 1, packet id 0)
        payload.extend([1u8, 0u8]);

        stream.write_all(&payload).await.map_err(|e| e.to_string())?;

        let mut response: Vec<u8> = Vec::new();
        let mut buf = [0u8; 4096];

        loop {
            let n = stream.read(&mut buf).await.map_err(|e| e.to_string())?;
            if n == 0 {
                return Err("Conexión cerrada por el servidor.".to_string());
            }
            response.extend_from_slice(&buf[..n]);
            if response.len() > 192 * 1024 {
                return Err("Respuesta de estado demasiado grande.".to_string());
            }

            if let Some((frame_len, frame_hdr_len)) = decode_varint(&response, 0)? {
                if frame_len < 0 || frame_len > 192 * 1024 {
                    return Err("Tamaño de paquete inválido.".to_string());
                }
                let total_expected = frame_hdr_len + (frame_len as usize);
                if response.len() < total_expected {
                    continue;
                }

                let (packet_id, pid_len) =
                    decode_varint(&response, frame_hdr_len)?.ok_or("Paquete incompleto.")?;
                if packet_id != 0 {
                    return Err("ID de paquete inesperado.".to_string());
                }
                let (json_len, jlen_bytes) = decode_varint(&response, frame_hdr_len + pid_len)?
                    .ok_or("Longitud JSON incompleta.")?;
                if json_len < 0 {
                    return Err("Longitud JSON negativa.".to_string());
                }
                let json_start = frame_hdr_len + pid_len + jlen_bytes;
                let json_end = json_start + (json_len as usize);
                if json_end > total_expected {
                    return Err("Payload JSON truncado.".to_string());
                }

                let json_val: serde_json::Value =
                    serde_json::from_slice(&response[json_start..json_end])
                        .map_err(|e| e.to_string())?;
                let players = json_val["players"]["online"].as_u64().unwrap_or(0) as u32;
                let max_players = json_val["players"]["max"].as_u64().unwrap_or(0) as u32;
                let version_name: Option<String> = json_val["version"]["name"]
                    .as_str()
                    .map(strip_mc_formatting)
                    .filter(|s| !s.is_empty())
                    .map(|s| s.chars().take(48).collect());
                let motd_raw = extract_motd_text(&json_val["description"], 0);
                let motd_clean = strip_mc_formatting(&motd_raw);
                let motd: Option<String> = if motd_clean.is_empty() {
                    None
                } else {
                    Some(motd_clean.chars().take(120).collect())
                };
                let favicon = sanitize_server_favicon(json_val["favicon"].as_str());

                let ver_lower = version_name.as_deref().unwrap_or("").to_ascii_lowercase();
                let motd_lower = motd.as_deref().unwrap_or("").to_ascii_lowercase();
                let is_offline_proxy = players == 0
                    && max_players == 0
                    && (ver_lower.contains("offline")
                        || motd_lower.contains("server is offline")
                        || motd_lower.contains("server not found")
                        || motd_lower.contains("servidor desconectado"));

                if is_offline_proxy {
                    let clean_ver = version_name.filter(|v| {
                        let low = v.to_ascii_lowercase();
                        !low.contains("offline") && low != "●"
                    });
                    return Ok(ServerStatus {
                        online: false,
                        players: Some(0),
                        max_players: Some(0),
                        latency: None,
                        version_name: clean_ver,
                        motd,
                        favicon,
                    });
                }

                return Ok(ServerStatus {
                    online: true,
                    players: Some(players),
                    max_players: Some(max_players),
                    latency: Some(started.elapsed().as_millis() as u64),
                    version_name,
                    motd,
                    favicon,
                });
            }
        }
    })
    .await;

    match res {
        Ok(Ok(status)) => Ok(status),
        _ => Ok(ServerStatus {
            online: false,
            players: None,
            max_players: None,
            latency: None,
            version_name: None,
            motd: None,
            favicon: None,
        }),
    }
}

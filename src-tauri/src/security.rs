use std::net::{Ipv4Addr, Ipv6Addr};
use std::path::{Component, Path, PathBuf};
use std::time::Duration;

use futures_util::StreamExt;
use reqwest::{redirect::Policy, Client};
use sha1::{Digest as Sha1Digest, Sha1};
use sha2::Sha512;
use tokio::fs::{self, File};
use tokio::io::AsyncWriteExt;
use url::{Host, Url};
use uuid::Uuid;

pub const ALLOWED_MINECRAFT_HOSTS: &[&str] = &[
    "piston-meta.mojang.com",
    "piston-data.mojang.com",
    "launchermeta.mojang.com",
    "launcher.mojang.com",
    "resources.download.minecraft.net",
    "libraries.minecraft.net",
    "meta.fabricmc.net",
    "maven.fabricmc.net",
    "meta.quiltmc.org",
    "maven.quiltmc.org",
    "maven.minecraftforge.net",
    "files.minecraftforge.net",
    "maven.neoforged.net",
    "repo.maven.apache.org",
];

pub const ALLOWED_MODRINTH_HOSTS: &[&str] = &[
    "api.modrinth.com",
    "cdn.modrinth.com",
    "github.com",
    "raw.githubusercontent.com",
    "objects.githubusercontent.com",
    "gitlab.com",
];

pub const ALLOWED_CURSEFORGE_HOSTS: &[&str] = &[
    "api.curseforge.com",
    "edge.forgecdn.net",
    "mediafilez.forgecdn.net",
    "media.forgecdn.net",
];

pub const ALLOWED_ICON_HOSTS: &[&str] = &[
    "cdn.modrinth.com",
    "cdn-raw.modrinth.com",
    "media.forgecdn.net",
    "mediafilez.forgecdn.net",
    "edge.forgecdn.net",
    "raw.githubusercontent.com",
];

pub const ALLOWED_SKIN_HOSTS: &[&str] = &[
    "api.minecraftservices.com",
    "api.mojang.com",
    "sessionserver.mojang.com",
    "textures.minecraft.net",
    "raw.githubusercontent.com",
];

pub const ALLOWED_JAVA_HOSTS: &[&str] = &[
    "api.adoptium.net",
    "github.com",
    "objects.githubusercontent.com",
    "release-assets.githubusercontent.com",
];

pub const ALLOWED_DNS_HOSTS: &[&str] = &["cloudflare-dns.com"];

pub const ORBYN_USER_AGENT: &str = "OrbynLauncher/1.0 (https://orblrch.lat)";

/// Construye un cliente HTTP endurecido: sin redirecciones automáticas (previene bypass de allowlist SSRF)
/// y timeouts explícitos.
pub fn hardened_http_client(timeout_secs: u64) -> Result<Client, String> {
    Client::builder()
        .user_agent(ORBYN_USER_AGENT)
        .redirect(Policy::none())
        .timeout(Duration::from_secs(timeout_secs))
        .connect_timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| format!("No se pudo inicializar el cliente HTTP seguro: {e}"))
}

/// Valida que una URL use HTTPS, sin credenciales ni puertos no estándar,
/// y pertenezca estrictamente a la lista blanca indicada.
pub fn validate_https_url(raw: &str, allowed_hosts: &[&str]) -> Result<Url, String> {
    let parsed = Url::parse(raw).map_err(|_| format!("URL inválida: {raw}"))?;
    if parsed.scheme() != "https" {
        return Err(format!("Solo se permite HTTPS: {raw}"));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() || parsed.port().is_some() {
        return Err(format!("URL con credenciales o puerto no permitido: {raw}"));
    }
    let host = parsed
        .host_str()
        .ok_or_else(|| "La URL no contiene host.".to_string())?;
    if !allowed_hosts
        .iter()
        .any(|allowed| allowed.eq_ignore_ascii_case(host))
    {
        return Err(format!("Origen remoto no autorizado: {host}"));
    }
    Ok(parsed)
}

fn is_public_ipv4(ip: Ipv4Addr) -> bool {
    let [a, b, c, _] = ip.octets();
    !(a == 0
        || a >= 240
        || ip.is_loopback()
        || ip.is_private()
        || ip.is_link_local()
        || ip.is_broadcast()
        || ip.is_documentation()
        || ip.is_multicast()
        || (a == 100 && (64..=127).contains(&b))
        || (a == 198 && matches!(b, 18 | 19))
        || (a == 192 && b == 0 && matches!(c, 0 | 2))
        || (a == 198 && b == 51 && c == 100)
        || (a == 203 && b == 0 && c == 113))
}

fn is_public_ipv6(ip: Ipv6Addr) -> bool {
    let s = ip.segments();
    if ip.is_unspecified() || ip.is_loopback() || ip.is_multicast() {
        return false;
    }
    // IPv4 mapeada (::ffff:a.b.c.d) o compatible (::a.b.c.d)
    if s[..5] == [0, 0, 0, 0, 0] {
        if s[5] == 0xffff {
            let v4 = Ipv4Addr::new(
                (s[6] >> 8) as u8,
                s[6] as u8,
                (s[7] >> 8) as u8,
                s[7] as u8,
            );
            return is_public_ipv4(v4);
        }
        return false;
    }
    // fc00::/7 (unique local), fe80::/10 (link local), fec0::/10 (site local)
    if (s[0] & 0xfe00) == 0xfc00
        || (s[0] & 0xffc0) == 0xfe80
        || (s[0] & 0xffc0) == 0xfec0
    {
        return false;
    }
    // 2001:db8::/32 (documentación)
    !(s[0] == 0x2001 && s[1] == 0x0db8)
}

/// Valida una URL HTTPS pública para descargas declaradas por un `.mrpack`
/// (por ejemplo mods alojados fuera de Modrinth/CurseForge). Exige HTTPS sin
/// credenciales ni puerto explícito y rechaza hosts locales, privados o internos.
pub fn validate_public_https_url(raw: &str) -> Result<Url, String> {
    let parsed = Url::parse(raw).map_err(|_| format!("URL inválida: {raw}"))?;
    if parsed.scheme() != "https" {
        return Err(format!("Solo se permite HTTPS: {raw}"));
    }
    if !parsed.username().is_empty() || parsed.password().is_some() || parsed.port().is_some() {
        return Err(format!("URL con credenciales o puerto no permitido: {raw}"));
    }
    let allowed = match parsed.host() {
        Some(Host::Ipv4(ip)) => is_public_ipv4(ip),
        Some(Host::Ipv6(ip)) => is_public_ipv6(ip),
        Some(Host::Domain(domain)) => {
            let host = domain.trim_end_matches('.').to_ascii_lowercase();
            host.contains('.')
                && host != "localhost"
                && !host.ends_with(".localhost")
                && !host.ends_with(".local")
                && !host.ends_with(".internal")
                && !host.ends_with(".lan")
                && !host.ends_with(".home.arpa")
        }
        None => false,
    };
    if !allowed {
        return Err(format!("Origen remoto no permitido: {raw}"));
    }
    Ok(parsed)
}

/// Valida una ruta relativa evitando Path Traversal (`..`), rutas absolutas,
/// caracteres de control, backslashes y nombres reservados de Windows.
pub fn safe_relative_path(raw: &str) -> Result<PathBuf, String> {
    if raw.is_empty()
        || raw.len() > 360
        || raw.starts_with('/')
        || raw.contains('\\')
        || raw.contains(':')
        || raw.bytes().any(|b| b < 0x20)
    {
        return Err(format!("Ruta relativa insegura rechazada: {raw}"));
    }

    let mut clean = PathBuf::new();
    for segment in raw.split('/') {
        if segment.is_empty()
            || segment == "."
            || segment == ".."
            || segment.ends_with('.')
            || segment.ends_with(' ')
        {
            return Err(format!("Segmento de ruta no permitido: {raw}"));
        }
        let stem = segment.split('.').next().unwrap_or("").to_ascii_lowercase();
        if matches!(
            stem.as_str(),
            "con"
                | "prn"
                | "aux"
                | "nul"
                | "com1"
                | "com2"
                | "com3"
                | "com4"
                | "com5"
                | "com6"
                | "com7"
                | "com8"
                | "com9"
                | "lpt1"
                | "lpt2"
                | "lpt3"
                | "lpt4"
                | "lpt5"
                | "lpt6"
                | "lpt7"
                | "lpt8"
                | "lpt9"
        ) {
            return Err(format!("Nombre reservado de sistema rechazado: {raw}"));
        }
        clean.push(segment);
    }

    if clean
        .components()
        .any(|c| !matches!(c, Component::Normal(_)))
    {
        return Err(format!("Ruta normalizada inválida: {raw}"));
    }

    Ok(clean)
}

/// Devuelve `true` si la ruta apunta a un archivo interno reservado del launcher
/// en la raíz de una instancia (`instance.json`, `loader_profile.json`, `icon.png`, `*.tmp`, etc.)
/// que los modpacks externos no deben sobrescribir.
pub fn is_reserved_instance_path(rel: &Path) -> bool {
    let mut comps = rel.components();
    if let (Some(Component::Normal(first)), None) = (comps.next(), comps.next()) {
        let lower = first.to_string_lossy().to_ascii_lowercase();
        return matches!(
            lower.as_str(),
            "instance.json"
                | "loader_profile.json"
                | "orbit-modpack.json"
                | "orbit-modpack-tracking.json"
                | "visco-publisher.json"
                | "visco-community.json"
                | "orbyn-modpack.json"
                | "icon.png"
                | "cover.png"
                | "cover.jpg"
                | "cover.jpeg"
                | "cover.webp"
                | "cover.gif"
                | "cover.mp4"
                | "cover.webm"
        ) || lower.ends_with(".tmp");
    }
    false
}

/// Impide que un modpack (.mrpack / CurseForge .zip) sobrescriba metadatos internos
/// del launcher en la raíz de una instancia (`instance.json`, `loader_profile.json`, etc.).
#[allow(dead_code)]
pub fn ensure_non_reserved_instance_path(rel: &Path) -> Result<(), String> {
    if is_reserved_instance_path(rel) {
        return Err(format!(
            "Archivo reservado del launcher rechazado en paquete externo: {}",
            rel.display()
        ));
    }
    Ok(())
}

/// Ejecuta una petición HTTP con reintentos automáticos ante HTTP 429 (respetando Retry-After),
/// errores 5xx transitorios y fallos temporales de red.
pub async fn send_with_retry<F, Fut>(mut make_req: F) -> Result<reqwest::Response, String>
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = Result<reqwest::Response, reqwest::Error>>,
{
    let mut last_err = String::new();
    for attempt in 0..4u32 {
        match make_req().await {
            Ok(resp) => {
                let code = resp.status().as_u16();
                if code == 429 || matches!(code, 500 | 502 | 503 | 504) {
                    let wait_secs = resp
                        .headers()
                        .get(reqwest::header::RETRY_AFTER)
                        .and_then(|v| v.to_str().ok())
                        .and_then(|s| s.parse::<u64>().ok())
                        .unwrap_or(1u64 << attempt)
                        .clamp(1, 15);
                    last_err = format!("HTTP {code}");
                    if attempt < 3 {
                        tokio::time::sleep(Duration::from_secs(wait_secs)).await;
                        continue;
                    }
                }
                return Ok(resp);
            }
            Err(e) => {
                last_err = e.to_string();
                if attempt < 3 {
                    tokio::time::sleep(Duration::from_millis(400 * (1u64 << attempt))).await;
                    continue;
                }
            }
        }
    }
    Err(format!("Error de red tras reintentos: {last_err}"))
}

pub fn is_valid_hex(value: &str, expected_len: usize) -> bool {
    value.len() == expected_len && value.bytes().all(|b| b.is_ascii_hexdigit())
}

pub async fn compute_file_sha1(path: &Path) -> Result<String, String> {
    let path_owned = path.to_path_buf();
    tokio::task::spawn_blocking(move || {
        use std::io::Read;
        let mut file =
            std::fs::File::open(&path_owned).map_err(|e| format!("Error abriendo archivo: {e}"))?;
        let mut hasher = Sha1::new();
        let mut buf = [0u8; 16384];
        loop {
            let n = file
                .read(&mut buf)
                .map_err(|e| format!("Error leyendo archivo: {e}"))?;
            if n == 0 {
                break;
            }
            hasher.update(&buf[..n]);
        }
        Ok(hex::encode(hasher.finalize()))
    })
    .await
    .map_err(|e| format!("Error calculando SHA-1: {e}"))?
}

pub fn verify_bytes_hash(bytes: &[u8], expected_hex: &str, algorithm: &str) -> Result<(), String> {
    match algorithm {
        "sha512" => {
            if !is_valid_hex(expected_hex, 128) {
                return Err("Hash SHA-512 esperado inválido.".to_string());
            }
            let actual = hex::encode(Sha512::digest(bytes));
            if !actual.eq_ignore_ascii_case(expected_hex) {
                return Err("Verificación de integridad SHA-512 fallida.".to_string());
            }
            Ok(())
        }
        "sha1" => {
            if !is_valid_hex(expected_hex, 40) {
                return Err("Hash SHA-1 esperado inválido.".to_string());
            }
            let actual = hex::encode(Sha1::digest(bytes));
            if !actual.eq_ignore_ascii_case(expected_hex) {
                return Err("Verificación de integridad SHA-1 fallida.".to_string());
            }
            Ok(())
        }
        _ => Err("Algoritmo de hash no soportado.".to_string()),
    }
}

/// Descarga un archivo mediante streaming a un archivo temporal `.part`, imponiendo límite de bytes,
/// validando SHA-1 obligatoriamente y moviéndolo atómicamente al destino final.
pub async fn download_verified_sha1(
    client: &Client,
    url: &str,
    allowed_hosts: &[&str],
    dest: &Path,
    expected_sha1: &str,
    max_bytes: u64,
    label: &str,
) -> Result<(), String> {
    validate_https_url(url, allowed_hosts)?;
    if !is_valid_hex(expected_sha1, 40) {
        return Err(format!("Se rechaza archivo sin SHA-1 verificable: {label}"));
    }

    if fs::try_exists(dest).await.unwrap_or(false) {
        if let Ok(existing) = compute_file_sha1(dest).await {
            if existing.eq_ignore_ascii_case(expected_sha1) {
                return Ok(());
            }
        }
    }

    if let Some(parent) = dest.parent() {
        fs::create_dir_all(parent)
            .await
            .map_err(|e| format!("No se pudo crear directorio para {label}: {e}"))?;
    }

    let tmp_path = dest.with_extension(format!("{}.part", Uuid::new_v4()));

    let download_result: Result<(), String> = async {
        let resp = send_with_retry(|| client.get(url).send())
            .await
            .map_err(|e| format!("Error de red descargando {label}: {e}"))?;

        if !resp.status().is_success() {
            return Err(format!("HTTP {} descargando {label}", resp.status()));
        }

        if let Some(content_len) = resp.content_length() {
            if content_len > max_bytes {
                return Err(format!(
                    "El archivo {label} supera el tamaño máximo permitido."
                ));
            }
        }

        let mut file = File::create(&tmp_path)
            .await
            .map_err(|e| format!("No se pudo crear archivo temporal para {label}: {e}"))?;

        let mut stream = resp.bytes_stream();
        let mut hasher = Sha1::new();
        let mut total_written: u64 = 0;

        while let Some(chunk_res) = stream.next().await {
            let chunk = chunk_res.map_err(|e| format!("Error de flujo en {label}: {e}"))?;
            total_written += chunk.len() as u64;
            if total_written > max_bytes {
                return Err(format!(
                    "Descarga abortada: {label} excedió el límite de tamaño."
                ));
            }
            hasher.update(&chunk);
            file.write_all(&chunk)
                .await
                .map_err(|e| format!("Error escribiendo {label}: {e}"))?;
        }

        file.flush()
            .await
            .map_err(|e| format!("Error cerrando {label}: {e}"))?;
        drop(file);

        let actual_sha1 = hex::encode(hasher.finalize());
        if !actual_sha1.eq_ignore_ascii_case(expected_sha1) {
            return Err(format!(
                "Hash SHA-1 inválido para {label} (posible archivo corrupto o manipulado)."
            ));
        }

        let mut rename_err = None;
        for attempt in 0..4u8 {
            match fs::rename(&tmp_path, dest).await {
                Ok(()) => {
                    rename_err = None;
                    break;
                }
                Err(e) => {
                    rename_err = Some(e);
                    if attempt < 3 {
                        tokio::time::sleep(Duration::from_millis(40 * (attempt as u64 + 1))).await;
                    }
                }
            }
        }
        if let Some(e) = rename_err {
            return Err(format!("No se pudo mover {label} a su destino final: {e}"));
        }

        Ok(())
    }
    .await;

    if download_result.is_err() {
        let _ = fs::remove_file(&tmp_path).await;
    }

    download_result
}

/// Descarga bytes en memoria con límite estricto de tamaño, reintentos 429/5xx y validación HTTPS allowlist.
pub async fn fetch_bytes_limited(
    client: &Client,
    url: &str,
    allowed_hosts: &[&str],
    max_bytes: usize,
) -> Result<Vec<u8>, String> {
    validate_https_url(url, allowed_hosts)?;
    fetch_validated_bytes(client, url, max_bytes).await
}

/// Descarga bytes desde una URL HTTPS pública cualquiera (sin lista blanca de
/// proveedor), pensada para archivos de `.mrpack` que exigen verificación de hash.
/// Sigue redirecciones manualmente revalidando cada destino (HTTPS público).
pub async fn fetch_bytes_public_https(
    client: &Client,
    url: &str,
    max_bytes: usize,
) -> Result<Vec<u8>, String> {
    const MAX_REDIRECTS: usize = 6;
    let mut current = validate_public_https_url(url)?.to_string();
    for hop in 0..=MAX_REDIRECTS {
        let resp = send_with_retry(|| client.get(&current).send()).await?;
        let status = resp.status();
        if status.is_redirection() {
            if hop == MAX_REDIRECTS {
                return Err("Demasiadas redirecciones al descargar el archivo.".to_string());
            }
            let location = resp
                .headers()
                .get(reqwest::header::LOCATION)
                .and_then(|value| value.to_str().ok())
                .ok_or_else(|| "Redirección sin destino válido.".to_string())?;
            let base = Url::parse(&current).map_err(|_| "URL de origen inválida.".to_string())?;
            let next = base
                .join(location)
                .map_err(|_| "Destino de redirección inválido.".to_string())?;
            current = validate_public_https_url(next.as_str())?.to_string();
            continue;
        }
        if !status.is_success() {
            return Err(format!("El servidor remoto devolvió HTTP {status}"));
        }
        return read_limited_response(resp, max_bytes).await;
    }
    Err("No se pudo completar la descarga.".to_string())
}

async fn fetch_validated_bytes(
    client: &Client,
    url: &str,
    max_bytes: usize,
) -> Result<Vec<u8>, String> {
    let resp = send_with_retry(|| client.get(url).send()).await?;
    if !resp.status().is_success() {
        return Err(format!("El servidor remoto devolvió HTTP {}", resp.status()));
    }
    read_limited_response(resp, max_bytes).await
}

async fn read_limited_response(
    resp: reqwest::Response,
    max_bytes: usize,
) -> Result<Vec<u8>, String> {
    if let Some(len) = resp.content_length() {
        if len as usize > max_bytes {
            return Err("La respuesta supera el tamaño máximo permitido.".to_string());
        }
    }
    let mut stream = resp.bytes_stream();
    let mut buf = Vec::new();
    while let Some(chunk_res) = stream.next().await {
        let chunk = chunk_res.map_err(|e| format!("Error leyendo respuesta: {e}"))?;
        if buf.len() + chunk.len() > max_bytes {
            return Err("La respuesta excedió el límite máximo de bytes.".to_string());
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(buf)
}

/// Decodifica una imagen (PNG/JPEG/WebP), la recorta/escala de forma segura a máximo 256x256
/// y la vuelve a codificar como PNG limpio (elimina metadatos EXIF y rechaza archivos dañados).
pub fn sanitize_icon_to_png(bytes: &[u8]) -> Result<Vec<u8>, String> {
    use image::imageops::FilterType;
    use std::io::Cursor;

    if bytes.is_empty() || bytes.len() > 4 * 1024 * 1024 {
        return Err("La imagen de icono supera el límite permitido (4 MB).".to_string());
    }
    let decoded = image::load_from_memory(bytes)
        .map_err(|_| "Formato de imagen no válido. Usa PNG, JPG o WebP.".to_string())?;
    let resized = decoded.resize_to_fill(256, 256, FilterType::Lanczos3);
    let mut out = Cursor::new(Vec::new());
    resized
        .write_to(&mut out, image::ImageFormat::Png)
        .map_err(|e| format!("No se pudo procesar la imagen de icono: {e}"))?;
    Ok(out.into_inner())
}

/// Escribe un archivo de forma atómica con reintento ante bloqueos transitorios de Windows
/// y limpieza garantizada del archivo temporal si ocurre cualquier error.
pub async fn atomic_write_bytes(target: &Path, data: &[u8]) -> Result<(), String> {
    if let Some(parent) = target.parent() {
        fs::create_dir_all(parent)
            .await
            .map_err(|e| format!("No se pudo crear directorio: {e}"))?;
    }

    let tmp_path = target.with_extension(format!("{}.tmp", Uuid::new_v4()));
    if let Err(e) = fs::write(&tmp_path, data).await {
        let _ = fs::remove_file(&tmp_path).await;
        return Err(format!("No se pudo escribir archivo temporal: {e}"));
    }

    let mut last_err = None;
    for attempt in 0..4u8 {
        match fs::rename(&tmp_path, target).await {
            Ok(()) => return Ok(()),
            Err(e) => {
                last_err = Some(e);
                if attempt < 3 {
                    tokio::time::sleep(Duration::from_millis(40 * (attempt as u64 + 1))).await;
                }
            }
        }
    }

    let _ = fs::remove_file(&tmp_path).await;
    Err(format!(
        "No se pudo guardar {} en disco: {}",
        target.display(),
        last_err.map(|e| e.to_string()).unwrap_or_default()
    ))
}

/// Oculta secretos/tokens activos antes de enviar cualquier línea de log al frontend.
/// Re-evalúa offsets en cada coincidencia y trunca en límites UTF-8 seguros (sin `panic!`).
pub fn redact_sensitive_log(line: &str, secrets: &[String]) -> String {
    let mut sanitized = line.to_string();
    for secret in secrets {
        if secret.len() >= 8 {
            sanitized = sanitized.replace(secret, "[TOKEN REDACTADO]");
        }
    }

    const MARKERS: &[&str] = &[
        "--accesstoken ",
        "authorization: bearer ",
        "access_token=",
        "refresh_token=",
    ];

    for marker in MARKERS {
        let mut cursor = 0;
        while cursor < sanitized.len() {
            let lower_tail = sanitized[cursor..].to_ascii_lowercase();
            let Some(rel_idx) = lower_tail.find(marker) else {
                break;
            };
            let start = cursor + rel_idx + marker.len();
            if start >= sanitized.len() {
                break;
            }
            let rest = &sanitized[start..];
            let end_rel = rest
                .find(|c: char| c.is_whitespace() || matches!(c, '&' | '"' | '\'' | ',' | '}'))
                .unwrap_or(rest.len());
            sanitized.replace_range(start..start + end_rel, "[REDACTADO]");
            cursor = start + "[REDACTADO]".len();
        }
    }

    if sanitized.len() > 8000 {
        let mut cut = 8000;
        while cut > 0 && !sanitized.is_char_boundary(cut) {
            cut -= 1;
        }
        sanitized.truncate(cut);
    }
    sanitized
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn public_https_allows_public_hosts() {
        for url in [
            "https://cdn.modrinth.com/data/x/y.jar",
            "https://github.com/owner/repo/releases/download/v1/mod.jar",
            "https://downloads.example.org/files/mod.jar",
            "https://8.8.8.8/mod.jar",
        ] {
            let result = validate_public_https_url(url);
            assert!(result.is_ok(), "{url}: {result:?}");
        }
    }

    #[test]
    fn public_https_rejects_local_private_and_unsafe_urls() {
        for url in [
            "http://example.org/mod.jar",
            "https://localhost/mod.jar",
            "https://localhost./mod.jar",
            "https://mi-servidor.local/mod.jar",
            "https://intranet/mod.jar",
            "https://127.0.0.1/mod.jar",
            "https://10.0.0.5/mod.jar",
            "https://192.168.1.20/mod.jar",
            "https://172.16.4.2/mod.jar",
            "https://169.254.169.254/latest/meta-data/",
            "https://100.64.0.1/mod.jar",
            "https://[::1]/mod.jar",
            "https://[fd00::1]/mod.jar",
            "https://[fe80::1]/mod.jar",
            "https://[::ffff:127.0.0.1]/mod.jar",
            "https://user:pass@example.org/mod.jar",
            "https://example.org:8443/mod.jar",
        ] {
            assert!(validate_public_https_url(url).is_err(), "{url}");
        }
    }
}

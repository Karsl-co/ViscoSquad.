//! Discord Rich Presence nativo mediante IPC local (sin plugins externos).
//!
//! La tarjeta muestra el logo de ViscoSquad como imagen principal, el nombre de
//! la instancia que se está jugando, la versión de Minecraft con el cargador y
//! el tiempo transcurrido desde que arrancó el proceso.

use std::io;
use std::sync::Arc;
use std::time::Duration;

use serde_json::{json, Value};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::{watch, Mutex};
use tokio::time::timeout;
use uuid::Uuid;

/// Application ID público de la aplicación "ViscoSquad" en Discord Developer Portal.
/// No es un secreto: identifica la app que Discord muestra en la tarjeta.
pub const DISCORD_CLIENT_ID: &str = "1585450598227247146";

/// Nombre de la clave del recurso subido en Rich Presence → Art Assets.
/// Debe llamarse exactamente `logo` y usar el logo de ViscoSquad.
pub const DISCORD_LOGO_ASSET_KEY: &str = "logo";

const DISCORD_APP_NAME: &str = "ViscoSquad";
const MAX_FRAME_BYTES: usize = 1024 * 1024;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DiscordActivity {
    pub details: String,
    pub state: String,
    pub started_at_ms: u64,
}

impl DiscordActivity {
    pub fn for_game(
        instance_name: &str,
        mc_version: &str,
        loader: &str,
        started_at_ms: u64,
    ) -> Self {
        let details = sanitize_text(instance_name, "Minecraft");
        let version = sanitize_text(mc_version, "Minecraft");
        let loader = sanitize_text(loader, "");
        let state = if loader.is_empty() {
            format!("Minecraft {version}")
        } else {
            format!("Minecraft {version} · {loader}")
        };
        Self {
            details,
            state: truncate_chars(&state, 128),
            started_at_ms,
        }
    }

    pub fn to_json(&self) -> Value {
        json!({
            "details": self.details,
            "state": self.state,
            "timestamps": {
                "start": self.started_at_ms
            },
            "assets": {
                "large_image": DISCORD_LOGO_ASSET_KEY,
                "large_text": DISCORD_APP_NAME
            },
            "instance": false
        })
    }
}

fn sanitize_text(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect();
    let cleaned = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    if cleaned.chars().count() < 2 {
        return fallback.to_string();
    }
    truncate_chars(&cleaned, 128)
}

fn truncate_chars(value: &str, max_chars: usize) -> String {
    if value.chars().count() <= max_chars {
        return value.to_string();
    }
    value.chars().take(max_chars).collect()
}

#[derive(Clone, Debug)]
struct PlayingSession {
    instance_id: String,
    activity: DiscordActivity,
}

struct Data {
    enabled: bool,
    sessions: Vec<PlayingSession>,
}

struct Inner {
    data: Mutex<Data>,
    tx: watch::Sender<Option<DiscordActivity>>,
}

#[derive(Clone)]
pub struct DiscordState {
    inner: Arc<Inner>,
}

impl Default for DiscordState {
    fn default() -> Self {
        Self::new()
    }
}

impl DiscordState {
    pub fn new() -> Self {
        let (tx, _) = watch::channel(None);
        Self {
            inner: Arc::new(Inner {
                data: Mutex::new(Data {
                    enabled: true,
                    sessions: Vec::new(),
                }),
                tx,
            }),
        }
    }

    /// Lanza el trabajador que mantiene la conexión IPC con Discord.
    /// Debe llamarse con el runtime de Tokio ya activo.
    pub fn spawn_worker(&self) {
        let state = self.clone();
        tauri::async_runtime::spawn(async move {
            state.worker().await;
        });
    }

    pub async fn set_enabled(&self, enabled: bool) {
        let mut data = self.inner.data.lock().await;
        if data.enabled == enabled {
            return;
        }
        data.enabled = enabled;
        self.publish(&data);
    }

    pub async fn is_enabled(&self) -> bool {
        self.inner.data.lock().await.enabled
    }

    pub async fn start_playing(
        &self,
        instance_id: &str,
        instance_name: &str,
        mc_version: &str,
        loader: &str,
        started_at_ms: u64,
    ) {
        let activity = DiscordActivity::for_game(instance_name, mc_version, loader, started_at_ms);
        let mut data = self.inner.data.lock().await;
        data.sessions.retain(|s| s.instance_id != instance_id);
        data.sessions.push(PlayingSession {
            instance_id: instance_id.to_string(),
            activity,
        });
        self.publish(&data);
    }

    pub async fn clear_playing(&self, instance_id: &str) {
        let mut data = self.inner.data.lock().await;
        let before = data.sessions.len();
        data.sessions.retain(|s| s.instance_id != instance_id);
        if data.sessions.len() != before {
            self.publish(&data);
        }
    }

    fn publish(&self, data: &Data) {
        let desired = if data.enabled {
            data.sessions.last().map(|s| s.activity.clone())
        } else {
            None
        };
        self.inner.tx.send_replace(desired);
    }

    async fn worker(self) {
        let mut rx = self.inner.tx.subscribe();
        loop {
            if rx.borrow_and_update().is_none() {
                if rx.changed().await.is_err() {
                    break;
                }
                continue;
            }

            let client_id = DISCORD_CLIENT_ID.trim();
            if client_id.is_empty() {
                // Sin Application ID configurado no hay nada que enviar a Discord.
                if rx.changed().await.is_err() {
                    break;
                }
                continue;
            }

            match connect_ipc().await {
                Ok(conn) => {
                    if let Err(err) = self.run_connection(conn, client_id, &mut rx).await {
                        eprintln!("[discord] conexión IPC finalizada: {err}");
                        tokio::select! {
                            _ = tokio::time::sleep(Duration::from_secs(2)) => {}
                            changed = rx.changed() => {
                                if changed.is_err() {
                                    break;
                                }
                            }
                        }
                    }
                }
                Err(_) => {
                    // Discord no está abierto (o aún no ha creado su pipe): reintentar.
                    tokio::select! {
                        _ = tokio::time::sleep(Duration::from_secs(3)) => {}
                        changed = rx.changed() => {
                            if changed.is_err() {
                                break;
                            }
                        }
                    }
                }
            }
        }
    }

    async fn run_connection<S>(
        &self,
        conn: S,
        client_id: &str,
        rx: &mut watch::Receiver<Option<DiscordActivity>>,
    ) -> io::Result<()>
    where
        S: AsyncRead + AsyncWrite + Unpin,
    {
        let (mut reader, mut writer) = tokio::io::split(conn);

        // Handshake (opcode 0): {"v":1,"client_id":"..."}
        write_json_frame(
            &mut writer,
            0,
            &json!({ "v": 1, "client_id": client_id }),
        )
        .await?;

        let ready = timeout(Duration::from_secs(5), read_frame(&mut reader))
            .await
            .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "Discord no respondió al handshake"))??;
        if ready.opcode == 2 {
            return Err(io::Error::new(
                io::ErrorKind::ConnectionRefused,
                "Discord cerró la conexión durante el handshake",
            ));
        }
        if ready.opcode != 1 {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Respuesta de handshake inesperada de Discord",
            ));
        }
        let ready_value: Value = serde_json::from_slice(&ready.payload)
            .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
        if ready_value.get("evt").and_then(Value::as_str) != Some("READY") {
            return Err(io::Error::new(
                io::ErrorKind::PermissionDenied,
                "Discord rechazó la aplicación (revisa el Application ID)",
            ));
        }

        let mut last_sent: Option<Option<DiscordActivity>> = None;

        loop {
            let current = rx.borrow_and_update().clone();
            if last_sent.as_ref() != Some(&current) {
                send_set_activity(&mut writer, current.as_ref()).await?;
                last_sent = Some(current.clone());
            }
            if current.is_none() {
                // Actividad limpiada: Discord la retira al recibir activity=null.
                return Ok(());
            }

            tokio::select! {
                changed = rx.changed() => {
                    if changed.is_err() {
                        return Ok(());
                    }
                }
                frame = read_frame(&mut reader) => {
                    let frame = frame?;
                    match frame.opcode {
                        // PING del servidor: responder PONG con el mismo payload.
                        3 => {
                            write_frame(&mut writer, 4, &frame.payload).await?;
                        }
                        // CLOSE
                        2 => return Ok(()),
                        // Respuesta a SET_ACTIVITY u otras notificaciones.
                        1 => {
                            if let Ok(value) = serde_json::from_slice::<Value>(&frame.payload) {
                                if value.get("evt").and_then(Value::as_str) == Some("ERROR") {
                                    let message = value
                                        .get("data")
                                        .and_then(|d| d.get("message"))
                                        .and_then(Value::as_str)
                                        .unwrap_or("error desconocido");
                                    eprintln!("[discord] Discord rechazó la actividad: {message}");
                                }
                            }
                        }
                        _ => {}
                    }
                }
            }
        }
    }
}

#[tauri::command]
pub async fn set_discord_presence_enabled(
    state: tauri::State<'_, DiscordState>,
    enabled: bool,
) -> Result<(), String> {
    state.set_enabled(enabled).await;
    Ok(())
}

#[tauri::command]
pub async fn get_discord_presence_enabled(
    state: tauri::State<'_, DiscordState>,
) -> Result<bool, String> {
    Ok(state.is_enabled().await)
}

async fn send_set_activity<W>(
    writer: &mut W,
    activity: Option<&DiscordActivity>,
) -> io::Result<()>
where
    W: AsyncWrite + Unpin,
{
    let payload = json!({
        "cmd": "SET_ACTIVITY",
        "args": {
            "pid": std::process::id(),
            "activity": activity.map(|a| a.to_json())
        },
        "nonce": Uuid::new_v4().to_string()
    });
    write_json_frame(writer, 1, &payload).await
}

fn encode_frame(opcode: u32, payload: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(8 + payload.len());
    out.extend_from_slice(&opcode.to_le_bytes());
    out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
    out.extend_from_slice(payload);
    out
}

fn encode_json_frame(opcode: u32, payload: &Value) -> io::Result<Vec<u8>> {
    let bytes = serde_json::to_vec(payload)
        .map_err(|e| io::Error::new(io::ErrorKind::InvalidData, e))?;
    Ok(encode_frame(opcode, &bytes))
}

async fn write_frame<W: AsyncWrite + Unpin>(
    writer: &mut W,
    opcode: u32,
    payload: &[u8],
) -> io::Result<()> {
    writer.write_all(&encode_frame(opcode, payload)).await?;
    writer.flush().await
}

async fn write_json_frame<W: AsyncWrite + Unpin>(
    writer: &mut W,
    opcode: u32,
    payload: &Value,
) -> io::Result<()> {
    let frame = encode_json_frame(opcode, payload)?;
    writer.write_all(&frame).await?;
    writer.flush().await
}

struct Frame {
    opcode: u32,
    payload: Vec<u8>,
}

async fn read_frame<R: AsyncRead + Unpin>(reader: &mut R) -> io::Result<Frame> {
    let mut header = [0u8; 8];
    reader.read_exact(&mut header).await?;
    let opcode = u32::from_le_bytes([header[0], header[1], header[2], header[3]]);
    let len = u32::from_le_bytes([header[4], header[5], header[6], header[7]]) as usize;
    if len > MAX_FRAME_BYTES {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "Trama de Discord demasiado grande",
        ));
    }
    let mut payload = vec![0u8; len];
    if len > 0 {
        reader.read_exact(&mut payload).await?;
    }
    Ok(Frame { opcode, payload })
}

#[cfg(windows)]
async fn connect_ipc() -> io::Result<tokio::net::windows::named_pipe::NamedPipeClient> {
    use tokio::net::windows::named_pipe::ClientOptions;

    let mut last_err = None;
    for i in 0..10 {
        let path = format!(r"\\.\pipe\discord-ipc-{i}");
        match timeout(Duration::from_secs(1), async move {
            ClientOptions::new().open(path)
        })
        .await
        {
            Ok(Ok(client)) => return Ok(client),
            Ok(Err(err)) => last_err = Some(err),
            Err(_) => {
                last_err = Some(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "Tiempo de espera agotado conectando a Discord",
                ));
            }
        }
    }
    Err(last_err.unwrap_or_else(|| {
        io::Error::new(io::ErrorKind::NotFound, "Discord IPC no está disponible")
    }))
}

#[cfg(not(windows))]
async fn connect_ipc() -> io::Result<tokio::net::UnixStream> {
    let base = std::env::var_os("XDG_RUNTIME_DIR")
        .or_else(|| std::env::var_os("TMPDIR"))
        .map(std::path::PathBuf::from)
        .unwrap_or_else(|| std::path::PathBuf::from("/tmp"));
    let mut last_err = None;
    for i in 0..10 {
        let path = base.join(format!("discord-ipc-{i}"));
        match timeout(Duration::from_secs(1), tokio::net::UnixStream::connect(&path)).await {
            Ok(Ok(stream)) => return Ok(stream),
            Ok(Err(err)) => last_err = Some(err),
            Err(_) => {
                last_err = Some(io::Error::new(
                    io::ErrorKind::TimedOut,
                    "Tiempo de espera agotado conectando a Discord",
                ));
            }
        }
    }
    Err(last_err.unwrap_or_else(|| {
        io::Error::new(io::ErrorKind::NotFound, "Discord IPC no está disponible")
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn activity_payload_uses_launcher_logo_and_elapsed_timestamp() {
        let activity = DiscordActivity::for_game("Viscoland", "1.20.1", "Forge", 1_700_000_000_000);
        let value = activity.to_json();
        assert_eq!(value["details"], "Viscoland");
        assert_eq!(value["state"], "Minecraft 1.20.1 · Forge");
        assert_eq!(value["timestamps"]["start"], 1_700_000_000_000u64);
        assert_eq!(value["assets"]["large_image"], DISCORD_LOGO_ASSET_KEY);
        assert_eq!(value["assets"]["large_text"], "ViscoSquad");
        assert_eq!(value["instance"], false);
    }

    #[test]
    fn activity_text_is_sanitized_and_truncated() {
        let long_name = "A".repeat(160);
        let activity = DiscordActivity::for_game(&long_name, "1.21.1", "Fabric\n", 42);
        assert_eq!(activity.details.chars().count(), 128);
        assert_eq!(activity.state, "Minecraft 1.21.1 · Fabric");
        let fallback = DiscordActivity::for_game(" ", "1.21.1", "", 42);
        assert_eq!(fallback.details, "Minecraft");
        assert_eq!(fallback.state, "Minecraft 1.21.1");
    }

    #[test]
    fn frame_roundtrip_preserves_opcode_and_payload() {
        let payload = br#"{"cmd":"SET_ACTIVITY"}"#;
        let encoded = encode_frame(1, payload);
        assert_eq!(&encoded[0..4], &1u32.to_le_bytes());
        assert_eq!(&encoded[4..8], &(payload.len() as u32).to_le_bytes());
        assert_eq!(&encoded[8..], payload);

        let mut cursor = std::io::Cursor::new(encoded);
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("runtime");
        let frame = runtime.block_on(read_frame(&mut cursor)).expect("frame");
        assert_eq!(frame.opcode, 1);
        assert_eq!(frame.payload, payload);
    }

    #[test]
    fn clear_set_activity_serializes_null_activity() {
        let value = json!({
            "cmd": "SET_ACTIVITY",
            "args": {
                "pid": 123u32,
                "activity": Option::<DiscordActivity>::None.map(|a| a.to_json())
            },
            "nonce": "abc"
        });
        assert!(value["args"]["activity"].is_null());
    }

    #[test]
    #[ignore = "requiere Discord abierto en el equipo"]
    fn live_discord_roundtrip() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("runtime");
        runtime.block_on(async {
            let state = DiscordState::new();
            state
                .start_playing("probe", "Viscoland", "1.20.1", "Forge", 1_700_000_000_000)
                .await;
            let mut rx = state.inner.tx.subscribe();
            let conn = timeout(Duration::from_secs(3), connect_ipc())
                .await
                .expect("connect timeout")
                .expect("connect ipc");
            let conn_fut = state.run_connection(conn, DISCORD_CLIENT_ID, &mut rx);
            tokio::pin!(conn_fut);
            tokio::select! {
                res = &mut conn_fut => panic!("run_connection terminó antes de limpiar: {:?}", res),
                _ = tokio::time::sleep(Duration::from_secs(2)) => {}
            }
            state.clear_playing("probe").await;
            let res = timeout(Duration::from_secs(3), &mut conn_fut)
                .await
                .expect("clear timeout");
            assert!(res.is_ok(), "run_connection failed: {:?}", res.err());
        });
    }

    #[test]
    fn ipc_handshake_sets_activity_answers_ping_and_clears() {
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .expect("runtime");
        runtime.block_on(async {
            let state = DiscordState::new();
            state
                .start_playing("inst-1", "Viscoland", "1.20.1", "Forge", 1_700_000_000_000)
                .await;
            let mut rx = state.inner.tx.subscribe();
            let (client, mut server) = tokio::io::duplex(64 * 1024);
            let worker_state = state.clone();
            let conn_task = tokio::spawn(async move {
                worker_state.run_connection(client, "1234567890", &mut rx).await
            });

            let hello = timeout(Duration::from_secs(2), read_frame(&mut server))
                .await
                .expect("handshake timeout")
                .expect("handshake frame");
            assert_eq!(hello.opcode, 0);
            let hello_json: Value = serde_json::from_slice(&hello.payload).expect("hello json");
            assert_eq!(hello_json["v"], 1);
            assert_eq!(hello_json["client_id"], "1234567890");

            write_json_frame(&mut server, 1, &json!({ "evt": "READY", "data": {} }))
                .await
                .expect("ready");

            let set_frame = timeout(Duration::from_secs(2), read_frame(&mut server))
                .await
                .expect("set activity timeout")
                .expect("set activity frame");
            assert_eq!(set_frame.opcode, 1);
            let set_json: Value = serde_json::from_slice(&set_frame.payload).expect("set json");
            assert_eq!(set_json["cmd"], "SET_ACTIVITY");
            assert_eq!(set_json["args"]["pid"], std::process::id());
            assert_eq!(set_json["args"]["activity"]["details"], "Viscoland");
            assert_eq!(set_json["args"]["activity"]["state"], "Minecraft 1.20.1 · Forge");
            assert_eq!(set_json["args"]["activity"]["assets"]["large_image"], "logo");
            assert_eq!(
                set_json["args"]["activity"]["timestamps"]["start"],
                1_700_000_000_000u64
            );

            write_frame(&mut server, 3, b"ping-123")
                .await
                .expect("ping");
            let pong = timeout(Duration::from_secs(2), read_frame(&mut server))
                .await
                .expect("pong timeout")
                .expect("pong frame");
            assert_eq!(pong.opcode, 4);
            assert_eq!(pong.payload, b"ping-123");

            state.clear_playing("inst-1").await;
            let clear_frame = timeout(Duration::from_secs(2), read_frame(&mut server))
                .await
                .expect("clear timeout")
                .expect("clear frame");
            let clear_json: Value =
                serde_json::from_slice(&clear_frame.payload).expect("clear json");
            assert_eq!(clear_json["cmd"], "SET_ACTIVITY");
            assert!(clear_json["args"]["activity"].is_null());

            let result = timeout(Duration::from_secs(2), conn_task)
                .await
                .expect("connection task timeout")
                .expect("connection task join");
            assert!(result.is_ok(), "run_connection failed: {:?}", result.err());
        });
    }
}

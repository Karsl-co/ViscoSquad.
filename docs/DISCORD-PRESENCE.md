# Rich Presence de Discord

ViscoSquad muestra una tarjeta de actividad en Discord mientras hay una instancia de Minecraft en ejecución:

- Aplicación: **ViscoSquad** (`Application ID` público `1585450598227247146`).
- Imagen principal: logo de ViscoSquad, subido como recurso de Rich Presence con la clave `logo`.
- Línea 1: nombre de la instancia o modpack (por ejemplo, `Viscoland`).
- Línea 2: `Minecraft <versión> · <cargador>` (por ejemplo, `Minecraft 1.20.1 · Forge`).
- Tiempo transcurrido: se inicia cuando arranca el proceso de Minecraft y se borra automáticamente al cerrarlo o detenerlo.

## Archivos

- `src-tauri/src/discord.rs`: cliente IPC nativo (Windows named pipe `\\.\pipe\discord-ipc-0..9`; en otros sistemas, socket Unix), reconexión automática, handshake, ping/pong y envío de `SET_ACTIVITY`.
- `src-tauri/src/launcher.rs`: registra la actividad al lanzar Minecraft y la retira al terminar el proceso.
- `src/App.tsx` y `src/lib/state.ts`: ajuste `discordPresenceEnabled` (activado por defecto).
- `Ajustes → General → Discord`: interruptor «Rich Presence de Discord».
- `assets/viscosquad-logo.png`: logo de 512×512 px listo para subir al Discord Developer Portal.
- `assets/viscosquad-logo.svg`: fuente vectorial del logo.

## Discord Developer Portal

La aplicación se creó en <https://discord.com/developers/applications> con el nombre **ViscoSquad**. El recurso `logo` está en **Rich Presence → Recursos de arte** y corresponde a `assets/viscosquad-logo.png`.

El `Application ID` es público y no supone un secreto. No requiere ningún token ni credencial privada en el launcher.

## Comportamiento

- Solo se muestra presencia cuando Minecraft está en ejecución; al cerrar el juego se elimina.
- Si Discord no está abierto, el cliente reintenta conectarse cada pocos segundos sin bloquear el launcher.
- Si se desactiva el interruptor, se limpia la actividad al instante; si se vuelve a activar mientras se juega, reaparece con el tiempo transcurrido desde el inicio real.
- Con varias instancias abiertas a la vez, se muestra la última que se inició.
- El ajuste se guarda en los ajustes locales del launcher (`orbyn.settings.v2`).

## Pruebas

```powershell
$env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"
cd src-tauri
cargo test --target x86_64-pc-windows-msvc --lib discord
```

Con Discord abierto se puede probar el roundtrip real contra el pipe local:

```powershell
cargo test --target x86_64-pc-windows-msvc --lib discord::tests::live_discord_roundtrip -- --ignored --exact --nocapture
```

# Actualizaciones de ViscoSquad para Windows x64

Para publicar los cambios de este proyecto local, ejecuta `Publicar-ViscoSquad.bat` en la cuenta de Windows usada para la firma. Escribe las notas y confirma la versión. El script aumenta la versión de parche, compila, firma y verifica los instaladores. Antes de publicar comprueba los hashes de todos los archivos de la entrega en GitHub, incluido el `distribution.json` de la entrega anterior.

La publicación utiliza la sesión de Git Credential Manager de `Posho07208`. No sube los archivos del proyecto. El repositorio `Posho07208/viscosquad` también se usa para distribuir contenido: cualquier versión marcada como **Latest** debe conservar `distribution.json` y `latest.json`. Usa el script de publicación para mantener ambos enlaces. `Compilar-ViscoSquad.bat` solo compila localmente.

Los archivos de firma están en `%LOCALAPPDATA%\ViscoSquadSigning`. La clave está cifrada y `password.dpapi` está vinculado a esta cuenta de Windows. Antes de cambiar de equipo, guarda una copia protegida de la clave privada y su contraseña recuperada en un gestor de secretos. Copiar el archivo DPAPI por sí solo no permite recuperar la contraseña en otro equipo. Nunca los publiques ni los guardes dentro del proyecto.

## Si se interrumpe una entrega

Comprueba primero la versión local en `src-tauri/tauri.conf.json` y la última versión en GitHub. Si falló la compilación antes de subir archivos, corrige el fallo y ejecuta `powershell -NoProfile -ExecutionPolicy Bypass -File scripts/sign-release.ps1` desde la raíz del proyecto.

Para reanudar la subida de la misma versión usa `node scripts/publish-release.mjs --publish vX.Y.Z`, sustituyendo `vX.Y.Z` por la etiqueta exacta y manteniendo las mismas notas en `VISCO_RELEASE_NOTES`. Si ya hay un borrador, reutiliza los mismos instaladores y firmas. Los archivos distintos a los del borrador se rechazan. Nunca reemplaces una versión ya publicada.

## Comprobar el canal sin instalar

`node scripts/check-published.mjs` descarga ambos instaladores y verifica las firmas y los hashes contra la copia local. Para comprobar también el actualizador nativo en Windows, ejecuta desde `src-tauri`:

```powershell
cargo rustc --example check_release -- -C link-arg=/MANIFEST:EMBED -C link-arg=/MANIFESTINPUT:examples/check_release.manifest
.\target\debug\examples\check_release.exe
```

El ejemplo usa el manifiesto de controles de Windows que Tauri normalmente añade solo al ejecutable principal. Simula una versión anterior, descarga la actualización y verifica que se rechacen los datos modificados. No inicia el instalador.

## Usuarios

Instala el `.exe` de instalación o el `.msi` de la versión 1.0.2 o superior. El launcher consulta GitHub al iniciar y cada 30 minutos. También puedes consultar desde Ajustes. Cierra Minecraft antes de pulsar **Actualizar ahora**. La actualización comprueba la firma y versión del instalador y mantiene el identificador de aplicación `com.viscosquad.launcher`. Una copia portátil suelta no se reemplaza al instalar: abre el acceso directo de la versión instalada.

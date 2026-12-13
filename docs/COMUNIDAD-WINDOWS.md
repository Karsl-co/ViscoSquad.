# ViscoSquad — entrega para Windows

## Qué incluye

- Interfaz nueva: navegación con etiquetas, tonos verde oscuro y lima, portada de juego, catálogo comunitario y biblioteca local.
- Catálogo central conectado por defecto a:
  `https://raw.githubusercontent.com/Posho07208/RustCraft-Catalog/main/catalog/index.json`
- **Viscoland / visco 2**, Minecraft **1.20.1**, Forge **47.4.28**, desde el release indicado.
- Descarga del ZIP verificada con SHA-256, lectura del manifiesto CurseForge y descarga de los mods requeridos mediante el instalador nativo.
- Actualización del catálogo al entrar en Inicio, al recuperar el foco y cada 60 segundos mientras Inicio está abierto. GitHub puede tardar unos minutos en renovar su caché.
- Las revisiones nuevas se instalan en una instancia independiente para conservar mundos y ajustes anteriores.
- Instaladores Windows x64 NSIS (`.exe`) y MSI (`.msi`).

No se han publicado cambios, releases ni archivos. La consulta y descarga del catálogo existente son operaciones de lectura.

## Usar el launcher

1. Abre el ejecutable o instala la edición Windows.
2. En Inicio → Comunidad RustCraft, pulsa **Añadir a mi biblioteca** en Viscoland.
3. Espera a que termine. El instalador obtiene los mods desde CurseForge. Si la API omite la URL, intenta el archivo exacto del CDN oficial usando su ID y nombre y verifica su SHA-1. Si el archivo no está disponible o no coincide, muestra el nombre del mod que falló y no entrega un pack incompleto.
4. Selecciona tu cuenta y la instancia. Instala Java desde el launcher si lo solicita y pulsa **Jugar ahora**.

Minecraft 1.20.1 necesita **Java 17**. El catálogo remoto declara Java 8; el launcher se guía por la versión real de Minecraft. Las copias locales de los JSON incluidas aquí ya indican Java 17.

## Añadir instancias para todos

El propietario administra los archivos de **Posho07208/RustCraft-Catalog**. Los jugadores solo consultan ese catálogo.

Puedes preparar los archivos **localmente**:

```powershell
npm run catalog:edit
```

El editor pide nombre, versiones, ruta del ZIP y URL del release. Calcula su SHA-256 y actualiza `catalog/index.json` y `catalog/modpacks/<id>.json`. No realiza ninguna subida.

Cuando tú decidas compartir los cambios:

1. Coloca el ZIP exportado de CurseForge en un release de tu repositorio.
2. Actualiza los JSON del catálogo en la rama `main` de ese repositorio. Para futuras ediciones, parte siempre de la última copia del catálogo.
3. Conserva los IDs; usa una versión nueva para cada actualización. Cambia `latest`, `updatedAt` y añade la versión a `versions`.
4. Para ocultar una instancia, marca `retired: true` en el índice.

Todos los launchers conectados al mismo catálogo mostrarán el cambio al sincronizar, sin recompilar. **Crear una instancia local en el launcher no la publica**: el catálogo lo administras únicamente tú.

Publicar solo un ZIP en un release no lo añade al índice automáticamente. Debe tener su entrada y su archivo de detalle.

## Compilar en Windows

Requisitos: Node.js 20+, Rust estable, Visual Studio C++ Build Tools y WebView2.

```powershell
npm ci
npm run tauri:dev
npm run tauri:build
```

Salidas habituales:

```text
src-tauri/target/x86_64-pc-windows-msvc/release/viscosquad-launcher.exe
src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/
src-tauri/target/x86_64-pc-windows-msvc/release/bundle/msi/
```

Si `CARGO_TARGET_DIR` está configurado, Cargo usa esa carpeta en lugar de `src-tauri/target`.

ViscoSquad utiliza el identificador `com.viscosquad.launcher`, almacenamiento y credenciales independientes. La migración automática de datos del launcher original está desactivada.

La actualización automática del ejecutable original está desactivada en esta edición para conservar el rediseño. El catálogo sí se actualiza de forma independiente.

## Verificaciones y alcance

El ZIP entregado por el release es una exportación de CurseForge con un manifiesto de mods, no contiene los JAR. Su instalación requiere conexión a CurseForge y a los proveedores de Minecraft/Forge. La API Key de CurseForge se puede configurar en Ajustes si el servicio la solicita.

El editor y los JSON son herramientas para el administrador; no deben distribuirse como credenciales ni requieren claves de GitHub dentro del launcher.

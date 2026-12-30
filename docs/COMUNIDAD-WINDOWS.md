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

## Viscoland desde ViscoSquad 1.0.4

El catálogo sigue mostrando `visco-2`. En el catálogo oficial, los clientes 1.0.4 y posteriores instalan sus mods desde `catalog/viscoland-live.json` de `Posho07208/RustCraft-Catalog`. Este archivo contiene la lista firmada de nombres, URL de proveedores y hashes SHA-256. El ZIP 1.0.0 queda para clientes antiguos. El canal está fijado a Minecraft 1.20.1 y Forge 47.4.28.

### Administrador

1. Abre la instancia original en este perfil de Windows. Debe mostrar **Viscoland · Administrador**. Crear otra instancia con el mismo nombre no da permisos.
2. Si vas a hacer varios cambios, desmarca **Publicar automáticamente** mientras preparas y pruebas el conjunto. Con Minecraft cerrado, pulsa **Publicar ahora** y vuelve a activar la casilla.
3. Se publican los `.jar` activos de la carpeta `mods` de esa instancia, excepto Essential y EnchantingPlus con sus nombres de archivo habituales. Desactivar un mod equivale a retirarlo. No renombres los dos mods personales. No se comparten mundos, cuentas ni configuraciones.
4. Deja abierto el launcher. Comprueba cambios después del arranque y cada dos minutos, siempre que la instancia esté libre. GitHub puede tardar unos minutos en servir el archivo nuevo. Si un archivo no se identifica en CurseForge o Modrinth, su descarga no coincide, o la lista está vacía, la publicación se cancela.

La publicación usa Git para Windows instalado en `C:\Program Files\Git`, la sesión de Git Credential Manager con acceso al catálogo y la clave de CurseForge del administrador para identificar mods de ese proveedor. La firma Ed25519 y el vínculo a la instancia se guardan en el Administrador de credenciales de Windows (`viscoland-owner-v1` y `viscoland-instance-v1`). Son independientes de la firma del launcher. No elimines estas credenciales ni `visco-community.json` de la instancia original. Si se pierde la clave privada, preparar una actualización del launcher con otra clave pública será necesario para cambiar la identidad del firmante.

### Jugadores

Instala desde Inicio o conserva la instalación del catálogo. La primera sincronización usa la lista original de 57 mods para reconocer los archivos anteriores. Si se perdió el registro local del catálogo, abre la instancia compatible llamada Viscoland y pulsa **Vincular a Viscoland**. La opción **Actualizar automáticamente** permite pausar las actualizaciones, y **Sincronizar ahora** busca cambios de inmediato.

Las actualizaciones reemplazan o retiran archivos de la lista anterior solo si coinciden con su hash. Si un archivo personal ocupa una ruta que necesita el pack, muévelo fuera de `mods` antes de sincronizar. Los cambios en mods pueden afectar al contenido de un mundo al abrirlo en Minecraft; guarda copias de tus mundos antes de retirar mods que añadan bloques u objetos.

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

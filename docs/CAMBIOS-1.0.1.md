# ViscoSquad 1.0.1

## Instalación de Viscoland

La API de CurseForge devolvía `downloadUrl: null` para estos archivos:

| Mod | Archivo CurseForge |
| --- | --- |
| Entity Culling | 10144385 |
| Decocraft | 7092533 |
| Shovel | 7561882 |
| Aquaculture Delight | 6259758 |
| Christmas Delight | 9846404 |

Los archivos exactos están disponibles en el CDN oficial. El instalador ahora resuelve su URL a partir del ID y nombre entregados por CurseForge y verifica el SHA-1 antes de guardarlos. No se han eliminado ni actualizado mods del pack.

Si una descarga falla, el mensaje identifica el archivo y su ID. Se conserva el rechazo de archivos sin integridad verificable.

## Aplicar la corrección

Instala `ViscoSquad_1.0.1_x64-setup.exe` y vuelve a pulsar **Añadir a mi biblioteca** en Viscoland. La corrección está en el launcher: no hace falta cambiar el ZIP ni el catálogo remoto.

La versión 1.0.1 se distribuye localmente; no se ha publicado en GitHub. Cada persona que tenga la versión 1.0.0 necesitará instalar la nueva versión del launcher.

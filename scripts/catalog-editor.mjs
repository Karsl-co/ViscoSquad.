import { createInterface } from 'node:readline/promises'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { basename, resolve } from 'node:path'

// Local administrator helper. It never uploads files or contacts GitHub.
const root = resolve('catalog')
const index = JSON.parse(await readFile(resolve(root, 'index.json'), 'utf8'))
const terminal = createInterface({ input: process.stdin, output: process.stdout })
const ask = async (label, fallback = '') => (await terminal.question(`${label}${fallback ? ` [${fallback}]` : ''}: `)).trim() || fallback
try {
  console.log('Editor local · RustCraft\nInstancias:', index.modpacks.map(item => item.id).join(', '))
  const id = await ask('ID de instancia (minúsculas, números y guiones)')
  if (!/^[a-z0-9-]{1,64}$/.test(id)) throw new Error('ID inválido.')
  const old = index.modpacks.find(item => item.id === id)
  const name = await ask('Nombre', old?.name)
  const summary = await ask('Descripción', old?.summary)
  const version = await ask('Versión del pack', '1.0.0')
  const minecraft = await ask('Minecraft', '1.20.1')
  const loader = await ask('Loader: vanilla / forge / fabric / neoforge / quilt', 'forge')
  const loaderVersion = await ask('Versión del loader', old?.latest.loaderVersion ?? '')
  const javaMajor = Number(await ask('Java requerido', '17'))
  const zipPath = await ask('Ruta del ZIP de CurseForge')
  const downloadUrl = await ask('URL del archivo en releases de RustCraft-Catalog')
  const url = new URL(downloadUrl)
  if (url.protocol !== 'https:' || url.host !== 'github.com' || !url.pathname.startsWith('/Posho07208/RustCraft-Catalog/releases/download/'))
    throw new Error('Usa una URL de descarga de releases de RustCraft-Catalog.')
  if (!name || name.length > 80 || summary.length > 1000 ||
      !/^[a-zA-Z0-9._-]{1,40}$/.test(minecraft) ||
      !/^[a-zA-Z0-9._+-]{1,100}$/.test(version) ||
      !['vanilla', 'forge', 'fabric', 'neoforge', 'quilt'].includes(loader) ||
      ![8, 17, 21, 25].includes(javaMajor)) throw new Error('Metadatos inválidos.')
  const bytes = await readFile(zipPath.replace(/^"|"$/g, ''))
  if (bytes.length > 256 * 1024 * 1024 || bytes.readUInt16LE(0) !== 0x4b50) throw new Error('ZIP inválido o mayor de 256 MB.')
  const now = new Date().toISOString()
  let detail = { id, versions: [] }
  if (old) detail = JSON.parse(await readFile(resolve(root, `modpacks/${id}.json`), 'utf8'))
  if (detail.versions.some(item => item.version === version))
    throw new Error('Esa versión ya existe. Usa una versión nueva para conservar el historial.')
  const release = {
    version, minecraft, loader, loaderVersion, format: 'zip', downloadUrl,
    fileName: basename(zipPath), sha256: createHash('sha256').update(bytes).digest('hex'),
    size: bytes.length, releasedAt: now, javaMajor,
  }
  const entry = {
    ...old, id, name, summary, author: old?.author ?? 'Administrador',
    retired: false, latest: { version, minecraft, loader, loaderVersion, updatedAt: now, size: bytes.length, javaMajor },
    detail: `modpacks/${id}.json`, updatedAt: now,
  }
  detail = { ...detail, id, name, description: summary, retired: false, versions: [release, ...detail.versions] }
  const next = { ...index, generatedAt: now, modpacks: [...index.modpacks.filter(item => item.id !== id), entry] }
  await mkdir(resolve(root, 'modpacks'), { recursive: true })
  await writeFile(resolve(root, `modpacks/${id}.json`), JSON.stringify(detail, null, 2) + '\n')
  await writeFile(resolve(root, 'index.json'), JSON.stringify(next, null, 2) + '\n')
  console.log(`Guardado LOCALMENTE en catalog/. No se ha subido nada.\nPara compartirlo, actualiza estos archivos en tu repositorio RustCraft-Catalog cuando lo decidas.`)
} catch (err) {
  console.error(err.message)
  process.exitCode = 1
} finally { terminal.close() }

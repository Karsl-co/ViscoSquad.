import { spawnSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { resolve } from 'node:path'

const repository = 'Karsl-co/ViscoSquad.'
const tag = 'v1.0.1'
const directory = resolve(import.meta.dirname, '../Instaladores-Windows')
const names = ['ViscoSquad_1.0.1_x64-setup.exe', 'ViscoSquad_1.0.1_x64_en-US.msi']
const credential = spawnSync('git', ['credential', 'fill'], {
  input: `protocol=https\nhost=github.com\npath=${repository}.git\n\n`,
  encoding: 'utf8',
  env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' },
})
const token = credential.stdout?.split('\n').find(line => line.startsWith('password='))?.slice(9).trim()
if (!token) throw new Error('Inicia sesión en GitHub mediante Git Credential Manager.')
const headers = {
  Authorization: `Bearer ${token}`,
  Accept: 'application/vnd.github+json',
  'User-Agent': 'ViscoSquad-Publisher',
  'X-GitHub-Api-Version': '2022-11-28',
}
async function api(path, method = 'GET', body) {
  const response = await fetch(`https://api.github.com/repos/${repository}${path}`, {
    method, headers: { ...headers, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  if (response.status === 404 && method === 'GET') return null
  if (!response.ok) throw new Error(`GitHub ${method} ${path}: HTTP ${response.status}`)
  return response.json()
}
const hash = bytes => createHash('sha256').update(bytes).digest('hex')
const files = await Promise.all(names.map(async name => {
  const bytes = await readFile(resolve(directory, name))
  return { name, bytes, sha256: hash(bytes) }
}))
const sums = files.map(file => `${file.sha256}  ${file.name}`).join('\n') + '\n'
await writeFile(resolve(directory, 'SHA256SUMS-1.0.1.txt'), sums)
files.push({ name: 'SHA256SUMS-1.0.1.txt', bytes: Buffer.from(sums), sha256: hash(sums) })

const repo = await api('')
if (!repo?.permissions?.push) throw new Error('No hay permiso de escritura en el repositorio.')
const existing = await api(`/releases/tags/${tag}`)
if (existing) throw new Error('La release ya existe. No se sobrescribirá.')
if (repo.size === 0) {
  const readme = `# ViscoSquad

Launcher de Minecraft para **Windows x64**, con catálogo comunitario RustCraft y la instancia Viscoland.

## Descargar

Entra en [Releases](https://github.com/${repository}/releases/latest) y descarga **ViscoSquad_1.0.1_x64-setup.exe**.
También está disponible el instalador MSI.

## Versión 1.0.1

Corrige la instalación de Entity Culling, Decocraft, Shovel, Aquaculture Delight y Christmas Delight desde el CDN oficial, verificando sus hashes SHA-1.

El catálogo se sincroniza desde [RustCraft-Catalog](https://github.com/Posho07208/RustCraft-Catalog).
Las nuevas revisiones de modpacks se instalan manualmente en una instancia independiente.

Basado en Orbyn. No afiliado a Mojang ni Microsoft.
`
  await api('/contents/README.md', 'PUT', {
    message: 'Presentación de ViscoSquad para Windows',
    content: Buffer.from(readme).toString('base64'),
    branch: repo.default_branch,
  })
  console.log('README creado en el repositorio vacío.')
}
const release = await api('/releases', 'POST', {
  tag_name: tag, target_commitish: repo.default_branch,
  name: 'ViscoSquad 1.0.1', draft: true, prerelease: false,
  body: `## ViscoSquad para Windows x64

- Interfaz rediseñada y catálogo comunitario RustCraft con Viscoland.
- Corregida la descarga de los cinco mods de CurseForge: Entity Culling, Decocraft, Shovel, Aquaculture Delight y Christmas Delight.
- Descargas desde el CDN oficial con verificación de integridad.

**Instalación:** descarga \`ViscoSquad_1.0.1_x64-setup.exe\`, instala esta versión y vuelve a añadir Viscoland.
No hace falta modificar el ZIP del modpack ni su catálogo.

También se incluye el instalador MSI y el archivo de hashes SHA-256.
`,
})
for (const file of files) {
  const response = await fetch(`https://uploads.github.com/repos/${repository}/releases/${release.id}/assets?name=${encodeURIComponent(file.name)}`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/octet-stream' },
    body: file.bytes,
  })
  if (!response.ok) throw new Error(`No se pudo subir ${file.name}: HTTP ${response.status}. La release queda en borrador.`)
  const asset = await response.json()
  if (asset.size !== file.bytes.length || (asset.digest && asset.digest !== `sha256:${file.sha256}`))
    throw new Error(`No se pudo verificar ${file.name}. La release queda en borrador.`)
  console.log(`Subido y verificado: ${file.name}`)
}
const published = await api(`/releases/${release.id}`, 'PATCH', { draft: false, make_latest: 'true' })
console.log(`Publicado: ${published.html_url}`)

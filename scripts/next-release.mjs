import assert from 'node:assert/strict'
import fs from 'node:fs'
import { createInterface } from 'node:readline/promises'
import { execFileSync } from 'node:child_process'

const remote = await fetch('https://api.github.com/repos/Posho07208/viscosquad/releases/latest')
assert.ok(remote.ok, 'No se pudo comprobar la versión publicada')
const { tag_name } = await remote.json()
const current = JSON.parse(fs.readFileSync('src-tauri/tauri.conf.json')).version
assert.equal(tag_name, `v${current}`, 'La versión local y la publicada deben coincidir. Revisa si hay una publicación pendiente.')
const [major, minor, patch] = current.split('.')
const version = `${major}.${minor}.${Number(patch) + 1}`
const ui = createInterface({ input: process.stdin, output: process.stdout })
const notes = await ui.question(`Cambios de ViscoSquad ${version}: `)
const confirmation = await ui.question(`Para compilar, firmar y publicar en Posho07208/viscosquad, escribe PUBLICAR ${version}: `)
ui.close()
if (confirmation.trim() !== `PUBLICAR ${version}`) process.exit(0)
const changes = new Map()
for (const [file, count] of [['package.json', 1], ['package-lock.json', 2], ['src-tauri/tauri.conf.json', 1], ['src-tauri/Cargo.toml', 1]]) {
  const text = fs.readFileSync(file, 'utf8')
  let edits = 0
  const updated = text.replace(/^(\s*(?:"version": |version = )")([\d.]+)"/gm, (match, prefix, old) => {
    if (edits >= count) return match
    assert.equal(old, current, file)
    edits++
    return `${prefix}${version}"`
  })
  assert.equal(edits, count, file)
  changes.set(file, updated)
}
for (const [file, text] of changes) fs.writeFileSync(file, text)
process.env.VISCO_RELEASE_NOTES = notes.trim()
execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', 'scripts/sign-release.ps1'], { stdio: 'inherit' })
execFileSync(process.execPath, ['scripts/publish-release.mjs', '--publish', `v${version}`], { stdio: 'inherit' })
execFileSync(process.execPath, ['scripts/check-published.mjs'], { stdio: 'inherit' })

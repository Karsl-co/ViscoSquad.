import fs from 'node:fs'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { verifyPackage } from './verify-release.mjs'

const config = JSON.parse(fs.readFileSync('src-tauri/tauri.conf.json', 'utf8'))
const { pubkey, endpoints } = config.plugins.updater
const version = config.version
const local = `../ViscoSquad-release/v${version}`
const read = async url => {
  const res = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(120000) })
  assert.ok(res.ok, `${url}: HTTP ${res.status}`)
  return Buffer.from(await res.arrayBuffer())
}
const latest = JSON.parse(await read(endpoints[0]))
assert.equal(latest.version, version)
assert.deepEqual(latest.platforms['windows-x86_64'], latest.platforms['windows-x86_64-nsis'])
const sha256 = data => createHash('sha256').update(data).digest('hex')
await Promise.all(['nsis', 'msi'].map(async type => {
  const { url, signature } = latest.platforms[`windows-x86_64-${type}`]
  const filename = `ViscoSquad_${version}_x64${type === 'nsis' ? '-setup.exe' : '_en-US.msi'}`
  assert.equal(url, `https://github.com/Posho07208/viscosquad/releases/download/v${version}/${filename}`)
  const bytes = await read(url)
  verifyPackage(bytes, signature, pubkey, version, filename)
  assert.equal(sha256(bytes), sha256(fs.readFileSync(`${local}/${filename}`)))
  console.log(`${filename}: signed version and SHA-256 verified`)
}))
const distribution = await read(endpoints[0].replace('latest.json', 'distribution.json'))
JSON.parse(distribution)
console.log('distribution.json SHA-256:', sha256(distribution))

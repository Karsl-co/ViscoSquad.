import fs from 'node:fs'
import path from 'node:path'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { verifyPackage } from './verify-release.mjs'

const repo = 'Posho07208/viscosquad'
const api = `https://api.github.com/repos/${repo}`
const root = `https://github.com/${repo}/releases`
const config = JSON.parse(fs.readFileSync('src-tauri/tauri.conf.json'))
const { version } = config
assert.match(version, /^\d+\.\d+\.\d+$/)
assert.equal(JSON.parse(fs.readFileSync('package.json')).version, version)
assert.equal(fs.readFileSync('src-tauri/Cargo.toml', 'utf8').match(/^version = "([^"]+)"/m)?.[1], version)
assert.deepEqual(config.plugins.updater.endpoints, [`${root}/latest/download/latest.json`])
assert.equal(config.plugins.updater.requireSignedVersion, true)
const dir = path.resolve('../ViscoSquad-release', `v${version}`)
const tag = `v${version}`
const files = new Map()
const platforms = {}
const digest = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex')
for (const [type, suffix] of [['nsis', '-setup.exe'], ['msi', '_en-US.msi']]) {
  const name = `ViscoSquad_${version}_x64${suffix}`
  const bytes = fs.readFileSync(path.join(dir, name))
  const signature = fs.readFileSync(path.join(dir, name + '.sig'), 'utf8').trim()
  verifyPackage(bytes, signature, config.plugins.updater.pubkey, version, name)
  files.set(name, bytes)
  files.set(name + '.sig', Buffer.from(signature))
  platforms[`windows-x86_64-${type}`] = { signature, url: `${root}/download/${tag}/${name}` }
  console.log(name, digest(bytes), 'verified')
}
platforms['windows-x86_64'] = platforms['windows-x86_64-nsis']
const manifestPath = path.join(dir, 'latest.json')
const previousNotes = fs.existsSync(manifestPath) ? JSON.parse(fs.readFileSync(manifestPath)).notes : ''
const notes = process.env.VISCO_RELEASE_NOTES || previousNotes || `ViscoSquad ${tag} para Windows x64.`
const pub_date = fs.statSync(path.join(dir, `ViscoSquad_${version}_x64-setup.exe`)).mtime.toISOString()
const manifest = Buffer.from(JSON.stringify({ version, notes, pub_date, platforms }, null, 2))
files.set('latest.json', manifest)
fs.writeFileSync(manifestPath, manifest)

if (process.argv[2] === '--publish') {
  assert.equal(process.argv[3], tag, 'Confirm the exact release tag')
  const credential = execFileSync('git', ['credential','fill'], {
    input: 'protocol=https\nhost=github.com\nusername=Posho07208\n\n',
    encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
  })
  const token = credential.match(/^password=([^\r\n]+)$/m)?.[1]
  assert.ok(token, 'Sign in to GitHub using Git Credential Manager')
  async function request(url, method = 'GET', data) {
    assert.ok(url.startsWith(`${api}/`) || url.startsWith(`https://uploads.github.com/repos/${repo}/releases/`))
    const binary = Buffer.isBuffer(data)
    const response = await fetch(url, {
      method, redirect: 'error',
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'Content-Type': binary ? (url.endsWith('.json') ? 'application/json' : 'application/octet-stream') : 'application/json',
      },
      body: binary ? data : JSON.stringify(data),
    })
    if (!response.ok) throw new Error(`${method} ${url}: HTTP ${response.status}`)
    return response.json()
  }
  const old = await request(`${api}/releases/latest`)
  const previous = old.tag_name.replace(/^v/,'').split('.').map(Number)
  const next = version.split('.').map(Number)
  const changed = next.findIndex((part, i) => part !== (previous[i] ?? 0))
  assert.ok(changed >= 0 && next[changed] > (previous[changed] ?? 0), 'Version must increase')
  // Preserve the old distribution endpoint used by other clients.
  const distribution = old.assets.find(a => a.name === 'distribution.json')
  assert.ok(distribution?.browser_download_url.startsWith(`${root}/download/`))
  const res = await fetch(distribution.browser_download_url)
  assert.ok(res.ok)
  const data = Buffer.from(await res.arrayBuffer())
  assert.equal(digest(data), distribution.digest)
  files.set('distribution.json', data)
  const releases = await request(`${api}/releases`)
  let draft = releases.find(r => r.tag_name === tag)
  if (!draft) draft = await request(`${api}/releases`, 'POST', {
    tag_name: tag, name: `ViscoSquad ${tag}`, draft: true, prerelease: false,
    body: `${notes}\n\nWindows x64: instala **ViscoSquad_${version}_x64-setup.exe** o el MSI. Si usas una versión anterior a 1.0.2, instala esta versión manualmente para activar los avisos de actualización.`,
  })
  assert.ok(draft.draft && !draft.prerelease)
  assert.ok(draft.assets.every(a => files.has(a.name)), 'Unexpected draft asset')
  for (const [name, body] of files) {
    const uploaded = draft.assets.find(a => a.name === name) ?? await request(
      `https://uploads.github.com/repos/${repo}/releases/${draft.id}/assets?name=${encodeURIComponent(name)}`, 'POST', body)
    assert.equal(uploaded.digest, digest(body), `Invalid upload: ${name}`)
    console.log('Verified upload:', name)
  }
  assert.equal((await request(`${api}/releases/latest`)).id, old.id)
  const published = await request(`${api}/releases/${draft.id}`, 'PATCH', {draft:false, make_latest:'true'})
  console.log(published.html_url)
}

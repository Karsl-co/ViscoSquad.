import fs from 'node:fs'
import assert from 'node:assert/strict'

const config = JSON.parse(fs.readFileSync('src-tauri/tauri.conf.json', 'utf8'))
const pkg = JSON.parse(fs.readFileSync('package.json', 'utf8'))
const cargo = fs.readFileSync('src-tauri/Cargo.toml', 'utf8').match(/^version = "([^"]+)"/m)?.[1]
assert.equal(process.env.GITHUB_REF_NAME, `v${config.version}`, 'Tag must match tauri.conf.json version')
assert.equal(pkg.version, config.version)
assert.equal(cargo, config.version)
assert.ok(process.env.TAURI_SIGNING_PRIVATE_KEY, 'Configure secret TAURI_SIGNING_PRIVATE_KEY')
const pubkey = process.env.TAURI_SIGNING_PUBLIC_KEY?.trim()
assert.ok(pubkey && pubkey.length > 40 && !Buffer.from(pubkey, 'base64').toString().includes('RWQAAAAAAAA'),
  'Configure variable TAURI_SIGNING_PUBLIC_KEY with your real signing public key')
assert.match(process.env.GITHUB_REPOSITORY ?? '', /^[\w.-]+\/[\w.-]+$/)
// Never write the private key into a build config or artifact.
fs.writeFileSync('src-tauri/.release-config.json', JSON.stringify({
  bundle: { createUpdaterArtifacts: true },
  plugins: { updater: {
    pubkey,
    endpoints: [`https://github.com/${process.env.GITHUB_REPOSITORY}/releases/latest/download/latest.json`],
  } },
}, null, 2))

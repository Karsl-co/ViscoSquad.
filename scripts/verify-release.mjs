import assert from 'node:assert/strict'
import { createHash, createPublicKey, verify } from 'node:crypto'

// Check the Minisign prehash and trusted comment independently of the build CLI.
export function verifyPackage(bytes, signature, publicKey, version, name) {
  const lines = s => Buffer.from(s, 'base64').toString('utf8').trim().split(/\r?\n/)
  const pub = Buffer.from(lines(publicKey)[1], 'base64')
  const [, encoded, trusted, global] = lines(signature)
  const sig = Buffer.from(encoded, 'base64')
  assert.equal(sig.length, 74)
  assert.equal(sig.subarray(0, 2).toString(), 'ED')
  assert.ok(sig.subarray(2, 10).equals(pub.subarray(2, 10)), 'Wrong signing key')
  const key = createPublicKey({
    key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), pub.subarray(10)]),
    type: 'spki', format: 'der',
  })
  const raw = sig.subarray(10)
  const hash = createHash('blake2b512').update(bytes).digest()
  assert.ok(verify(null, hash, key, raw), 'Installer signature failed')
  assert.ok(trusted.startsWith('trusted comment: '))
  const comment = trusted.slice('trusted comment: '.length)
  assert.ok(verify(null, Buffer.concat([raw, Buffer.from(comment)]), key, Buffer.from(global, 'base64')), 'Trusted comment signature failed')
  assert.ok(comment.split('\t').includes(`version:${version}`), 'Incorrect signed version')
  assert.ok(comment.split('\t').includes(`file:${name}`), 'Incorrect signed filename')
}

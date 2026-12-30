import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

// Common UTF-8 sequences accidentally decoded as Windows-1252.
const broken = /\uFFFD|[\u00C2\u00C3][\u0080-\u00BF]|\u00E2[\u0080\u20AC][\u0080-\u00BF\u2018-\u201D\u20AC\u2122]/
const utf8 = new TextDecoder('utf-8', { fatal: true })
for (const root of ['src', 'src-tauri/src']) {
  for (const name of readdirSync(root, { recursive: true })) {
    if (!/\.(tsx?|rs|html|css|json)$/.test(name)) continue
    const path = join(root, name)
    let text
    try {
      text = utf8.decode(readFileSync(path))
    } catch (cause) {
      throw new Error(`${path}: UTF-8 inválido`, { cause })
    }
    const index = text.split('\n').findIndex(line => broken.test(line))
    if (index >= 0) throw new Error(`${path}:${index + 1}: posible error de codificación`)
  }
}

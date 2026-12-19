// Renders build/icon.svg into every icon format the packagers need:
//   build/icon.png   1024×1024 (Linux, and source for the others)
//   build/icon.ico   Windows (PNG-compressed entries)
//   build/icon.icns  macOS (requires macOS `iconutil`; skipped elsewhere)
//   src/renderer/assets/icon.png  in-app logo
// Usage: npm run icons

import { Resvg } from '@resvg/resvg-js'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const svg = fs.readFileSync(path.join(root, 'build/icon.svg'))

const render = size => new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng()

fs.writeFileSync(path.join(root, 'build/icon.png'), render(1024))
fs.writeFileSync(path.join(root, 'src/renderer/assets/icon.png'), render(128))

// ICO with embedded PNGs (supported since Windows Vista)
const icoSizes = [16, 24, 32, 48, 64, 128, 256]
const images = icoSizes.map(render)
const header = Buffer.alloc(6)
header.writeUInt16LE(0, 0)
header.writeUInt16LE(1, 2)
header.writeUInt16LE(images.length, 4)
let offset = 6 + 16 * images.length
const entries = images.map((png, i) => {
  const entry = Buffer.alloc(16)
  const size = icoSizes[i]
  entry.writeUInt8(size >= 256 ? 0 : size, 0)
  entry.writeUInt8(size >= 256 ? 0 : size, 1)
  entry.writeUInt16LE(1, 4) // color planes
  entry.writeUInt16LE(32, 6) // bits per pixel
  entry.writeUInt32LE(png.length, 8)
  entry.writeUInt32LE(offset, 12)
  offset += png.length
  return entry
})
fs.writeFileSync(path.join(root, 'build/icon.ico'), Buffer.concat([header, ...entries, ...images]))

if (process.platform === 'darwin') {
  const iconset = fs.mkdtempSync(path.join(os.tmpdir(), '2garmin-')) + '/icon.iconset'
  fs.mkdirSync(iconset)
  for (const size of [16, 32, 128, 256, 512]) {
    fs.writeFileSync(path.join(iconset, `icon_${size}x${size}.png`), render(size))
    fs.writeFileSync(path.join(iconset, `icon_${size}x${size}@2x.png`), render(size * 2))
  }
  execFileSync('iconutil', ['-c', 'icns', iconset, '-o', path.join(root, 'build/icon.icns')])
  fs.rmSync(path.dirname(iconset), { recursive: true, force: true })
} else {
  console.warn('Skipping icon.icns (needs macOS iconutil); the committed file is used.')
}

console.log('Icons written to build/ and src/renderer/assets/icon.png')

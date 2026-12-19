// Bundles the main process, preload script and renderer with esbuild and
// copies static renderer assets into dist/.
//
//   node scripts/build.mjs          production build (minified)
//   node scripts/build.mjs --dev    development build (sourcemaps, no minify)

import { build } from 'esbuild'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const dev = process.argv.includes('--dev')
const out = path.join(root, 'dist')

fs.rmSync(out, { recursive: true, force: true })

const common = {
  bundle: true,
  minify: !dev,
  sourcemap: dev ? 'inline' : false,
  logLevel: 'warning',
  legalComments: 'none',
}

await Promise.all([
  build({
    ...common,
    entryPoints: [path.join(root, 'src/main/index.ts')],
    outfile: path.join(out, 'main/index.js'),
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: ['electron'],
  }),
  build({
    ...common,
    entryPoints: [path.join(root, 'src/preload/index.ts')],
    outfile: path.join(out, 'preload/index.js'),
    platform: 'node',
    format: 'cjs',
    target: 'chrome140',
    external: ['electron'],
  }),
  build({
    ...common,
    entryPoints: [path.join(root, 'src/renderer/main.ts')],
    outfile: path.join(out, 'renderer/main.js'),
    platform: 'browser',
    format: 'iife',
    target: 'chrome140',
  }),
])

const renderer = path.join(root, 'src/renderer')
for (const file of ['index.html', 'styles.css']) {
  fs.copyFileSync(path.join(renderer, file), path.join(out, 'renderer', file))
}
fs.cpSync(path.join(renderer, 'assets'), path.join(out, 'renderer/assets'), { recursive: true })

console.log(`Built ${dev ? 'development' : 'production'} bundle into dist/`)

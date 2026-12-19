// Development only (macOS): rebrands node_modules' Electron so `npm start`
// shows "2Garmin" with the 2Garmin icon in the Dock and menu bar instead of
// "Electron". macOS takes the Dock name from the bundle's file name and the
// menu bar name from its Info.plist — neither can be changed at runtime — so
// the bundle is renamed to 2Garmin.app (and electron's path.txt updated) and
// its Info.plist and icon are replaced. Packaged builds are unaffected — they
// are branded by electron-builder. Idempotent; a no-op on other platforms.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const NAME = '2Garmin'

if (process.platform !== 'darwin') process.exit(0)

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const electronDir = path.join(root, 'node_modules', 'electron')
const dist = path.join(electronDir, 'dist')
const pathFile = path.join(electronDir, 'path.txt')
const stock = path.join(dist, 'Electron.app')
const app = path.join(dist, `${NAME}.app`)
const executable = `${NAME}.app/Contents/MacOS/Electron`

const current = () => (fs.existsSync(pathFile) ? fs.readFileSync(pathFile, 'utf8') : '')

// Electron downloads its binary lazily; make sure it is there. (A reinstall
// extracts a fresh Electron.app and resets path.txt — the rename below
// replaces any older 2Garmin.app with it.)
if (!fs.existsSync(path.join(dist, current() || 'missing'))) {
  execFileSync(process.execPath, [path.join(electronDir, 'install.js')], { stdio: 'inherit' })
}

let changed = false
if (fs.existsSync(stock)) {
  fs.rmSync(app, { recursive: true, force: true })
  fs.renameSync(stock, app)
  changed = true
}
if (current() !== executable) {
  fs.writeFileSync(pathFile, executable)
  changed = true
}

const plist = path.join(app, 'Contents', 'Info.plist')
const read = key => {
  try {
    return execFileSync('plutil', ['-extract', key, 'raw', plist], { encoding: 'utf8' }).trim()
  } catch {
    return ''
  }
}
const icon = path.join(root, 'build', 'icon.icns')
const appIcon = path.join(app, 'Contents', 'Resources', 'electron.icns')
const iconCurrent = fs.existsSync(appIcon) && fs.readFileSync(appIcon).equals(fs.readFileSync(icon))

if (
  !changed &&
  read('CFBundleName') === NAME &&
  read('CFBundleDisplayName') === NAME &&
  iconCurrent
)
  process.exit(0)

for (const key of ['CFBundleName', 'CFBundleDisplayName']) {
  execFileSync('plutil', ['-replace', key, '-string', NAME, plist])
}
fs.copyFileSync(icon, appIcon)
// editing the bundle invalidates its signature: re-sign ad-hoc
execFileSync('codesign', ['--force', '--deep', '--sign', '-', app], { stdio: 'ignore' })
// make LaunchServices / the Dock pick up the new name and icon
const lsregister =
  '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister'
if (fs.existsSync(lsregister)) {
  try {
    execFileSync(lsregister, ['-u', stock], { stdio: 'ignore' }) // forget the old name
  } catch {
    // not registered
  }
  execFileSync(lsregister, ['-f', app])
}
fs.utimesSync(app, new Date(), new Date())
console.log(`Branded development Electron as ${NAME}.app`)

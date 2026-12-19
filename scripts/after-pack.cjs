// electron-builder afterPack hook: ad-hoc code-sign the macOS app.
//
// 2Garmin is distributed without an Apple Developer certificate. Apple Silicon
// refuses to run unsigned arm64 code at all, and a bundle whose signature was
// invalidated by packaging shows up as "damaged". An ad-hoc signature
// ("codesign --sign -") needs no certificate and fixes both; users then only
// see the normal "unidentified developer" Gatekeeper prompt (see README).

const { execFileSync } = require('node:child_process')
const path = require('node:path')

exports.default = async function afterPack(context) {
  if (context.electronPlatformName !== 'darwin') return
  const appPath = path.join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`)
  console.log(`  • ad-hoc signing ${appPath}`)
  execFileSync('codesign', ['--force', '--deep', '--sign', '-', appPath], { stdio: 'inherit' })
  execFileSync('codesign', ['--verify', '--deep', '--strict', appPath], { stdio: 'inherit' })
}

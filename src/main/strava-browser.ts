// Strava login and download through Electron's own Chromium (no bundled
// browser needed). Ported from the Strava exporter's ElectronStravaDriver.

import { BrowserWindow, type Session } from 'electron'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { OriginalFile } from '../core/strava/client'
import { normalizeOriginal } from '../core/strava/client'
import type { StravaBrowser } from '../core/sync/service'
import type { Logger } from '../core/log'

const DOWNLOAD_TIMEOUT_MS = 60_000

export class ElectronStravaBrowser implements StravaBrowser {
  constructor(
    private readonly log: Logger,
    private readonly parent: () => BrowserWindow | null,
  ) {}

  login(
    loginUrl: string,
    dashboardUrl: string,
    validate: (cookie: string) => Promise<boolean>,
  ): Promise<string> {
    const origin = new URL(loginUrl).origin
    const parent = this.parent()
    const win = new BrowserWindow({
      width: 1024,
      height: 800,
      autoHideMenuBar: true,
      title: 'Log in to Strava',
      ...(parent ? { parent } : {}),
      // a fresh in-memory session: no stale cookies from earlier logins
      webPreferences: {
        partition: `strava-login-${Date.now()}`,
        sandbox: true,
        contextIsolation: true,
      },
    })

    return new Promise<string>((resolve, reject) => {
      const reached = (url: string) =>
        url === dashboardUrl ||
        url.startsWith(`${dashboardUrl}/`) ||
        url.startsWith(`${dashboardUrl}?`)
      let checking = false
      let settled = false

      const finish = (error: Error | null, cookie?: string) => {
        if (settled) return
        settled = true
        if (!win.isDestroyed()) {
          win.webContents.off('did-navigate', check)
          win.webContents.off('did-redirect-navigation', check)
          win.off('closed', onClosed)
          win.close()
        }
        if (error) reject(error)
        else resolve(cookie!)
      }

      const check = async (_event: unknown, url: string) => {
        if (!reached(url) || checking || settled || win.isDestroyed()) return
        checking = true
        try {
          // let Set-Cookie headers settle, then collect every cookie for the site
          await new Promise(r => setTimeout(r, 750))
          if (win.isDestroyed()) return
          const cookies = await win.webContents.session.cookies.get({ url: origin })
          const header = cookies.map(c => `${c.name}=${c.value}`).join('; ')
          if (await validate(header)) finish(null, header)
          else this.log.info('Waiting for the Strava session to become active…')
        } catch (error) {
          finish(error instanceof Error ? error : new Error(String(error)))
        } finally {
          checking = false
        }
      }
      const onClosed = () =>
        finish(new Error('The Strava login window was closed before login completed.'))

      win.webContents.on('did-navigate', check)
      win.webContents.on('did-redirect-navigation', check)
      win.on('closed', onClosed)
      win.loadURL(loginUrl).catch(() => {
        /* navigation errors surface as a closed/unfinished window */
      })
    })
  }

  async download(cookie: string, exportUrl: string): Promise<OriginalFile> {
    const origin = new URL(exportUrl).origin
    const win = new BrowserWindow({
      show: false,
      webPreferences: {
        partition: `strava-export-${Date.now()}`,
        sandbox: true,
        contextIsolation: true,
      },
    })
    const ses = win.webContents.session
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), '2garmin-strava-'))
    try {
      await setCookies(ses, origin, cookie)
      const file = await new Promise<OriginalFile>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error('Timed out waiting for the Strava download.')),
          DOWNLOAD_TIMEOUT_MS,
        )
        ses.once('will-download', (_event, item) => {
          const fileName = item.getFilename() || 'activity'
          const target = path.join(tmpDir, path.basename(fileName))
          item.setSavePath(target)
          item.once('done', (_e, state) => {
            clearTimeout(timer)
            if (state !== 'completed') return reject(new Error(`Strava download ${state}.`))
            resolve({ fileName, data: fs.readFileSync(target) })
          })
        })
        // ERR_ABORTED is expected when navigation turns into a download
        win.loadURL(exportUrl).catch(() => {})
      })
      return normalizeOriginal(file)
    } finally {
      if (!win.isDestroyed()) win.destroy()
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  }
}

async function setCookies(ses: Session, origin: string, header: string): Promise<void> {
  for (const part of header
    .split(';')
    .map(s => s.trim())
    .filter(Boolean)) {
    const idx = part.indexOf('=')
    if (idx <= 0) continue
    await ses.cookies.set({ url: origin, name: part.slice(0, idx), value: part.slice(idx + 1) })
  }
}

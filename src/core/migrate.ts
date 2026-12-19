// One-time import of state from the two apps 2Garmin replaces:
//  - mywhoosh2garmin (~/.mywhoosh2garmin): Garmin + MyWhoosh sessions, synced ids, emails
//  - Strava exporter data dir: Strava cookie, activity ids, converted FIT files,
//    uploaded/failed lists, Garmin tokens
// Nothing is overwritten: existing 2Garmin state always wins.

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { MigrationSummary, SettingKey } from '../shared/types'
import type { SettingsStore } from './config/settings'
import { readFitStartTime } from './fit/start-time'
import { hasTokens, OAUTH1_FILE, OAUTH2_FILE } from './garmin/tokens'
import { readJson, writeFileAtomic } from './util'
import { dataPaths, SourceStore, type LedgerEntry, type StoredActivity } from './sync/store'

export const STRAVA_EXPORTER_NAME = 'Strava Garmin Exporter'

/** Default locations of the previous apps' data. */
export function legacyLocations(
  home = os.homedir(),
  platform = process.platform,
  appData = process.env.APPDATA,
) {
  const userData =
    platform === 'darwin'
      ? path.join(home, 'Library', 'Application Support')
      : platform === 'win32'
        ? (appData ?? path.join(home, 'AppData', 'Roaming'))
        : (process.env.XDG_CONFIG_HOME ?? path.join(home, '.config'))
  return {
    mywhoosh2garmin: path.join(home, '.mywhoosh2garmin'),
    stravaExporter: path.join(userData, STRAVA_EXPORTER_NAME, 'data'),
  }
}

export interface MigrateOptions {
  dataDir: string
  settings: SettingsStore
  mywhoosh2garminDir?: string | null
  /** One or more Strava exporter data dirs (containing cookie.txt, ids.txt, files/...). */
  stravaDataDirs?: string[]
  /** Strava sport type assigned to imported ids (the old app's setting). */
  stravaSportType?: string
}

function copyIfMissing(from: string, to: string): boolean {
  if (!fs.existsSync(from) || fs.existsSync(to)) return false
  writeFileAtomic(to, fs.readFileSync(from))
  return true
}

function readList(file: string): string[] {
  const value = readJson<unknown>(file, [])
  return Array.isArray(value) ? value.map(String) : []
}

/** "Morning Row-123.fit" → { id: '123', name: 'Morning Row' }; "123-123.fit" → { id: '123' } */
export function parseExportedName(fileName: string): { id: string; name?: string } | null {
  const match = /^(.*)-(\d+)\.fit$/i.exec(fileName)
  if (!match) return null
  const [, prefix, id] = match
  return prefix && prefix !== id ? { id: id!, name: prefix } : { id: id! }
}

export function migrateLegacy(opts: MigrateOptions): MigrationSummary {
  const paths = dataPaths(opts.dataDir)
  const summary: MigrationSummary = {
    garminTokens: false,
    mywhooshSession: false,
    mywhooshSynced: 0,
    stravaCookie: false,
    stravaActivities: 0,
    stravaUploaded: 0,
    stravaFailed: 0,
    stravaFiles: 0,
    messages: [],
  }
  const now = new Date().toISOString()
  const garminCandidates: string[] = []

  // ------------------------------------------------------- mywhoosh2garmin
  const mw = opts.mywhoosh2garminDir
  if (mw && fs.existsSync(mw)) {
    summary.messages.push(`Found mywhoosh2garmin data in ${mw}.`)
    garminCandidates.push(mw)
    const session = readJson<{ access_token?: string; whoosh_id?: string }>(
      path.join(mw, 'mywhoosh_token.json'),
      {},
    )
    if (session.access_token && !fs.existsSync(paths.mywhooshSession)) {
      writeFileAtomic(paths.mywhooshSession, JSON.stringify(session, null, 2))
      summary.mywhooshSession = true
    }
    const synced = readJson<Record<string, string>>(path.join(mw, 'synced.json'), {})
    const entries: Record<string, LedgerEntry> = {}
    for (const [id, at] of Object.entries(synced)) {
      entries[id] = {
        status: 'uploaded',
        at: typeof at === 'string' ? at : now,
        detail: 'Imported from mywhoosh2garmin',
      }
    }
    summary.mywhooshSynced = new SourceStore('mywhoosh', paths.source('mywhoosh')).setEntries(
      entries,
    )
    const config = readJson<{ mywhoosh_email?: string; garmin_email?: string }>(
      path.join(mw, 'config.json'),
      {},
    )
    importSetting(opts.settings, 'MYWHOOSH_EMAIL', config.mywhoosh_email)
    importSetting(opts.settings, 'GARMIN_EMAIL', config.garmin_email)
  }

  // ---------------------------------------------------------- Strava exporter
  const strava = new SourceStore('strava', paths.source('strava'))
  for (const dir of opts.stravaDataDirs ?? []) {
    if (!fs.existsSync(dir)) continue
    summary.messages.push(`Found Strava exporter data in ${dir}.`)
    garminCandidates.push(path.join(dir, 'garmin'))
    if (copyIfMissing(path.join(dir, 'cookie.txt'), paths.stravaCookie)) summary.stravaCookie = true

    const activities = new Map<string, StoredActivity>()
    const placeholder = (id: string): StoredActivity => {
      let a = activities.get(id)
      if (!a) {
        a = { id, name: `Activity ${id}`, startTime: null, placeholder: true }
        if (opts.stravaSportType) a.sport = opts.stravaSportType
        activities.set(id, a)
      }
      return a
    }
    for (const id of readList(path.join(dir, 'ids.txt'))) placeholder(id)

    const filesDir = path.join(dir, 'files')
    const fileNames = fs.existsSync(filesDir)
      ? fs.readdirSync(filesDir).filter(f => /\.fit$/i.test(f))
      : []
    for (const fileName of fileNames) {
      const parsed = parseExportedName(fileName)
      if (!parsed) continue
      const activity = placeholder(parsed.id)
      if (parsed.name) activity.name = parsed.name
      const data = fs.readFileSync(path.join(filesDir, fileName))
      const start = readFitStartTime(data)
      if (start !== null) activity.startTime = new Date(start * 1000).toISOString()
      if (
        copyIfMissing(
          path.join(filesDir, fileName),
          path.join(paths.stravaFiles, `${parsed.id}.fit`),
        )
      ) {
        summary.stravaFiles++
      }
    }

    const ledger: Record<string, LedgerEntry> = {}
    for (const fileName of readList(path.join(dir, 'garmin-uploaded.txt'))) {
      const parsed = parseExportedName(fileName)
      if (!parsed) continue
      placeholder(parsed.id)
      ledger[parsed.id] = { status: 'uploaded', at: now, detail: 'Imported from Strava exporter' }
    }
    const uploaded = strava.setEntries(ledger)
    summary.stravaUploaded += uploaded

    const failed: Record<string, LedgerEntry> = {}
    for (const id of readList(path.join(dir, 'bad-ids.txt'))) {
      placeholder(id)
      failed[id] = {
        status: 'export-failed',
        at: now,
        detail: 'Could not be exported by the Strava exporter',
      }
    }
    summary.stravaFailed += strava.setEntries(failed)

    const fresh = [...activities.values()].filter(a => !strava.has(a.id))
    strava.upsert(fresh)
    summary.stravaActivities += fresh.length
  }

  // ------------------------------------------------------------ Garmin tokens
  if (!hasTokens(paths.garmin)) {
    const newest = garminCandidates
      .filter(dir => fs.existsSync(path.join(dir, OAUTH1_FILE)))
      .sort(
        (a, b) =>
          fs.statSync(path.join(b, OAUTH1_FILE)).mtimeMs -
          fs.statSync(path.join(a, OAUTH1_FILE)).mtimeMs,
      )[0]
    if (newest) {
      copyIfMissing(path.join(newest, OAUTH1_FILE), path.join(paths.garmin, OAUTH1_FILE))
      copyIfMissing(path.join(newest, OAUTH2_FILE), path.join(paths.garmin, OAUTH2_FILE))
      summary.garminTokens = true
    }
  }

  if (summary.messages.length === 0) summary.messages.push('No data from previous apps was found.')
  return summary
}

function importSetting(settings: SettingsStore, key: SettingKey, value: string | undefined): void {
  if (!value || settings.get(key)) return
  settings.saveValues({ [key]: value })
}

// Orchestrates everything the UI can do: connecting accounts, listing
// activities and uploading them to Garmin Connect. UI interaction (prompts,
// progress, browser windows) is injected so this runs headless in tests.

import fs from 'node:fs'
import path from 'node:path'
import type {
  ActivityItem,
  Connections,
  ConnectionStatus,
  Progress,
  PromptRequest,
  SourceId,
} from '../../shared/types'
import { isSynced } from '../../shared/types'
import type { Endpoints } from '../endpoints'
import { conversionConfig, stravaSport, type SettingsStore } from '../config/settings'
import { describeFix, fixMyWhooshFit } from '../fit/mywhoosh-fix'
import { readFitStartTime } from '../fit/start-time'
import { GarminClient } from '../garmin/client'
import { errorMessage, silentLogger, type Logger } from '../log'
import { activityStartIso, MyWhooshClient, parseRideDuration } from '../mywhoosh/client'
import { StravaClient, StravaDownloadBlockedError, type OriginalFile } from '../strava/client'
import { originalToFit, UnsupportedOriginalError } from '../strava/convert'
import { sportType } from '../strava/sport-types'
import {
  AuthRequiredError,
  CancelledError,
  randomBetween,
  readJson,
  sanitizeFileName,
  sleep as defaultSleep,
  throwIfCancelled,
  writeFileAtomic,
  writeJson,
  type FetchFn,
  type SleepFn,
} from '../util'
import { dataPaths, SourceStore, type DataPaths, type StoredActivity } from './store'

export interface UiBridge {
  /** Resolves null when the user cancels. */
  prompt(request: Omit<PromptRequest, 'id'>): Promise<string | null>
  progress(progress: Progress): void
  activityUpdated(item: ActivityItem): void
  connectionsChanged(connections: Connections): void
}

/** Browser-backed Strava operations (Electron windows in the app). */
export interface StravaBrowser {
  /** Interactive login; resolves with a cookie header that `validate` accepted. */
  login(
    loginUrl: string,
    dashboardUrl: string,
    validate: (cookie: string) => Promise<boolean>,
  ): Promise<string>
  /** Downloads an activity's original file through a real browser session. */
  download(cookie: string, exportUrl: string): Promise<OriginalFile>
}

export type DelayRange = [number, number]

export interface SyncServiceOptions {
  dataDir: string
  settings: SettingsStore
  endpoints: Endpoints
  ui: UiBridge
  logger?: Logger
  fetch?: FetchFn
  sleep?: SleepFn
  stravaBrowser?: StravaBrowser
  /** Force Strava downloads through the browser (skip the direct HTTP attempt). */
  stravaBrowserDownloads?: boolean
  delays?: Partial<{ stravaList: DelayRange; stravaExport: DelayRange; upload: DelayRange }>
}

const DEFAULT_DELAYS = {
  stravaList: [200, 2000] as DelayRange,
  stravaExport: [1000, 5000] as DelayRange,
  upload: [200, 2000] as DelayRange,
}

/** Seconds of tolerance when matching start times against Garmin. */
const START_TIME_TOLERANCE = 2

export const SOURCE_NAMES: Record<SourceId, string> = { mywhoosh: 'MyWhoosh', strava: 'Strava' }

export class SyncService {
  readonly paths: DataPaths
  readonly stores: Record<SourceId, SourceStore>
  private readonly log: Logger
  private readonly sleep: SleepFn
  private readonly delays: typeof DEFAULT_DELAYS
  private garminClient: GarminClient | null = null
  private garminDomain = ''
  readonly mywhoosh: MyWhooshClient
  readonly strava: StravaClient

  constructor(private readonly opts: SyncServiceOptions) {
    this.paths = dataPaths(opts.dataDir)
    this.log = opts.logger ?? silentLogger
    this.sleep = opts.sleep ?? defaultSleep
    this.delays = { ...DEFAULT_DELAYS, ...opts.delays }
    this.stores = {
      mywhoosh: new SourceStore('mywhoosh', this.paths.source('mywhoosh')),
      strava: new SourceStore('strava', this.paths.source('strava')),
    }
    const clientOpts = { endpoints: opts.endpoints, ...(opts.fetch ? { fetch: opts.fetch } : {}) }
    this.mywhoosh = new MyWhooshClient({ sessionFile: this.paths.mywhooshSession, ...clientOpts })
    this.strava = new StravaClient({ cookieFile: this.paths.stravaCookie, ...clientOpts })
    this.mywhoosh.resume()
    this.strava.resume()
  }

  // ------------------------------------------------------------------ helpers

  private get settings() {
    return this.opts.settings.resolve().values
  }

  private garmin(): GarminClient {
    const domain = this.settings.GARMIN_DOMAIN
    if (!this.garminClient || this.garminDomain !== domain) {
      this.garminDomain = domain
      this.garminClient = new GarminClient({
        tokenDir: this.paths.garmin,
        endpoints: this.opts.endpoints,
        domain,
        logger: this.log,
        ...(this.opts.fetch ? { fetch: this.opts.fetch } : {}),
      })
    }
    return this.garminClient
  }

  private wait(range: DelayRange): Promise<void> {
    return this.sleep(randomBetween(range[0], range[1]))
  }

  private get profileFile() {
    return path.join(this.paths.garmin, 'profile.json')
  }

  connections(): Connections {
    const values = this.settings
    const garminProfile = readJson<{ name?: string }>(this.profileFile, {})
    const garmin: ConnectionStatus = { connected: this.garmin().hasCachedSession() }
    const garminAccount = garminProfile.name || values.GARMIN_EMAIL
    if (garmin.connected && garminAccount) garmin.account = garminAccount
    const mywhoosh: ConnectionStatus = { connected: this.mywhoosh.isAuthenticated }
    if (mywhoosh.connected && values.MYWHOOSH_EMAIL) mywhoosh.account = values.MYWHOOSH_EMAIL
    const strava: ConnectionStatus = { connected: this.strava.cookieHeader !== null }
    return { garmin, mywhoosh, strava }
  }

  private notifyConnections(): void {
    this.opts.ui.connectionsChanged(this.connections())
  }

  /** Reads a credential from settings or asks the user (null = cancelled). */
  private async credential(
    key: 'GARMIN_EMAIL' | 'GARMIN_PASSWORD' | 'MYWHOOSH_EMAIL' | 'MYWHOOSH_PASSWORD',
    title: string,
    message: string,
  ): Promise<string> {
    const existing = this.settings[key]
    if (existing) return existing
    const secret = key.endsWith('PASSWORD')
    const answer = await this.opts.ui.prompt({
      title,
      message,
      kind: secret ? 'password' : 'text',
      placeholder: secret ? '' : 'you@example.com',
    })
    // passwords are used verbatim; emails are trimmed
    const value = secret ? answer : answer?.trim()
    if (!value) throw new CancelledError()
    // remember email addresses (never prompted passwords)
    if (!secret) this.opts.settings.saveValues({ [key]: value })
    return value
  }

  // ------------------------------------------------------------------- Garmin

  private garminConnecting: Promise<void> | null = null

  /** Interactive Garmin sign-in; concurrent callers (e.g. two sources uploading) share it. */
  connectGarmin(): Promise<void> {
    if (!this.garminConnecting) {
      this.garminConnecting = this.doConnectGarmin().finally(() => {
        this.garminConnecting = null
      })
    }
    return this.garminConnecting
  }

  private async doConnectGarmin(): Promise<void> {
    const email = await this.credential(
      'GARMIN_EMAIL',
      'Connect Garmin',
      'Your Garmin Connect email address:',
    )
    const password = await this.credential(
      'GARMIN_PASSWORD',
      'Connect Garmin',
      `Garmin Connect password for ${email}:`,
    )
    this.log.info(`Signing in to Garmin Connect as ${email}…`)
    const client = this.garmin()
    await client.login(email, password, async message => {
      const code = await this.opts.ui.prompt({
        title: 'Garmin security code',
        message,
        kind: 'code',
        placeholder: '123456',
      })
      return code ?? ''
    })
    const name = await client.getDisplayName()
    writeJson(this.profileFile, name ? { name } : {})
    this.log.success(`Connected to Garmin Connect${name ? ` as ${name}` : ''}.`)
    this.notifyConnections()
  }

  disconnectGarmin(): void {
    this.garmin().logout()
    fs.rmSync(this.profileFile, { force: true })
    this.log.info('Disconnected from Garmin Connect.')
    this.notifyConnections()
  }

  /** A Garmin session, connecting interactively when there is none. */
  private async garminSession(): Promise<GarminClient> {
    const client = this.garmin()
    try {
      await client.resume()
    } catch (error) {
      if (!(error instanceof AuthRequiredError)) throw error
      this.log.warn(error.message)
      await this.connectGarmin()
    }
    return client
  }

  // ------------------------------------------------------------------ sources

  async connect(source: SourceId): Promise<void> {
    if (source === 'mywhoosh') await this.connectMyWhoosh()
    else await this.connectStrava()
    this.notifyConnections()
  }

  disconnect(source: SourceId): void {
    if (source === 'mywhoosh') this.mywhoosh.logout()
    else this.strava.logout()
    this.log.info(`Disconnected from ${SOURCE_NAMES[source]}.`)
    this.notifyConnections()
  }

  private async connectMyWhoosh(): Promise<void> {
    const email = await this.credential(
      'MYWHOOSH_EMAIL',
      'Connect MyWhoosh',
      'Your MyWhoosh email address:',
    )
    const password = await this.credential(
      'MYWHOOSH_PASSWORD',
      'Connect MyWhoosh',
      `MyWhoosh password for ${email}:`,
    )
    this.log.info(`Signing in to MyWhoosh as ${email}…`)
    await this.mywhoosh.login(email, password)
    this.log.success('Connected to MyWhoosh.')
  }

  private async connectStrava(): Promise<void> {
    const browser = this.opts.stravaBrowser
    if (!browser) throw new Error('Strava login needs the desktop app.')
    this.log.info('Log in to Strava in the window that opened…')
    const cookie = await browser.login(this.strava.loginUrl, this.strava.dashboardUrl, c =>
      this.strava.validateCookie(c),
    )
    this.strava.setCookie(cookie)
    this.log.success('Connected to Strava.')
  }

  /** Re-reads all persisted state (after files were changed externally, e.g. by an import). */
  reload(): void {
    this.stores.mywhoosh.invalidate()
    this.stores.strava.invalidate()
    this.mywhoosh.resume()
    this.strava.resume()
    this.garminClient = null
    this.notifyConnections()
  }

  list(source: SourceId): ActivityItem[] {
    return this.stores[source].items()
  }

  async refresh(source: SourceId, full = false, signal?: AbortSignal): Promise<ActivityItem[]> {
    if (source === 'mywhoosh') await this.withMyWhoosh(() => this.refreshMyWhoosh(signal))
    else await this.refreshStrava(full, signal)
    return this.list(source)
  }

  /** Runs a MyWhoosh operation, re-logging in once when the session expired. */
  private async withMyWhoosh<T>(operation: () => Promise<T>): Promise<T> {
    if (!this.mywhoosh.isAuthenticated) await this.connect('mywhoosh')
    try {
      return await operation()
    } catch (error) {
      if (!(error instanceof AuthRequiredError)) throw error
      this.log.warn(error.message)
      this.notifyConnections()
      await this.connect('mywhoosh')
      return operation()
    }
  }

  private async refreshMyWhoosh(signal?: AbortSignal): Promise<void> {
    const days = Number(this.settings.MYWHOOSH_DAYS) || 0
    this.log.info(`Fetching MyWhoosh activities${days ? ` from the last ${days} days` : ''}…`)
    const activities = await this.mywhoosh.getActivities({
      sinceDays: days,
      ...(signal ? { signal } : {}),
    })
    this.stores.mywhoosh.upsert(
      activities.map(a => {
        const item: StoredActivity = {
          id: a.id,
          name: a.title?.trim() || 'MyWhoosh ride',
          startTime: activityStartIso(a),
          fileId: a.activityFileId,
          sport: 'Virtual Ride',
        }
        if (a.distance) item.distanceMeters = Math.round(a.distance * 1000)
        const duration = parseRideDuration(a.rideDuration)
        if (duration) item.durationSeconds = duration
        if (a.watt) item.avgPower = Math.round(a.watt)
        if (a.heartrate) item.avgHeartRate = Math.round(a.heartrate)
        return item
      }),
    )
    this.log.success(`Found ${activities.length} MyWhoosh activities.`)
  }

  private async refreshStrava(full: boolean, signal?: AbortSignal): Promise<void> {
    if (!this.strava.cookieHeader) await this.connect('strava')
    const sport = stravaSport(this.settings)
    const store = this.stores.strava
    this.log.info(`Fetching Strava ${sport.label} activities${full ? ' (full rescan)' : ''}…`)
    const run = () =>
      this.strava.listActivities({
        sportType: sport.stravaType,
        isKnown: id => !full && store.has(id) && !store.get(id)!.placeholder,
        onPage: (fetched, total) =>
          this.log.info(`Strava: ${fetched} new of ${total} ${sport.label} activities scanned…`),
        sleep: this.sleep,
        delayMs: () => randomBetween(this.delays.stravaList[0], this.delays.stravaList[1]),
        ...(signal ? { signal } : {}),
      })
    let listed
    try {
      listed = await run()
    } catch (error) {
      if (!(error instanceof AuthRequiredError)) throw error
      this.log.warn(error.message)
      this.strava.logout()
      this.notifyConnections()
      await this.connect('strava')
      listed = await run()
    }
    store.upsert(
      listed.map(a => {
        const item: StoredActivity = {
          id: a.id,
          name: a.name ?? `Activity ${a.id}`,
          startTime: a.startTime ?? null,
          sport: sport.stravaType,
        }
        if (a.distanceMeters !== undefined) item.distanceMeters = a.distanceMeters
        if (a.durationSeconds !== undefined) item.durationSeconds = a.durationSeconds
        return item
      }),
    )
    this.log.success(`Found ${listed.length} new Strava ${sport.label} activities.`)
  }

  // ------------------------------------------------------------------- upload

  /** Forgets the sync state (and cached FIT file) so activities can be retried. */
  reset(source: SourceId, ids: string[]): void {
    this.stores[source].clearEntries(ids)
    if (source === 'strava') {
      for (const id of ids) fs.rmSync(this.stravaCachePath(id), { force: true })
    }
    for (const id of ids) {
      const activity = this.stores[source].get(id)
      if (activity) this.opts.ui.activityUpdated(this.stores[source].item(activity))
    }
  }

  private stravaCachePath(id: string): string {
    return path.join(this.paths.stravaFiles, `${id}.fit`)
  }

  async upload(
    source: SourceId,
    ids: string[],
    signal?: AbortSignal,
  ): Promise<{ uploaded: number; skipped: number; failed: number }> {
    const store = this.stores[source]
    const pending = ids
      .map(id => store.get(id))
      .filter((a): a is StoredActivity => a !== undefined)
      .filter(a => !isSynced(store.entry(a.id)?.status ?? 'new'))
    const summary = { uploaded: 0, skipped: ids.length - pending.length, failed: 0 }
    if (pending.length === 0) {
      this.log.info('Nothing to upload — everything selected is already on Garmin.')
      return summary
    }

    const garmin = await this.garminSession()
    if (source === 'mywhoosh' && !this.mywhoosh.isAuthenticated) await this.connect('mywhoosh')

    this.log.info('Checking which activities are already on Garmin Connect…')
    const starts = pending.map(a => (a.startTime ? Date.parse(a.startTime) : NaN))
    const since = starts.every(Number.isFinite)
      ? new Date(Math.min(...starts) - 2 * 86400_000)
      : undefined
    const garminStarts = new Set(
      await garmin.getActivityStartTimes({
        ...(since ? { since } : {}),
        onPage: n => this.log.info(`Read ${n} Garmin activities…`),
      }),
    )
    const onGarmin = (start: number) => {
      for (let d = -START_TIME_TOLERANCE; d <= START_TIME_TOLERANCE; d++)
        if (garminStarts.has(start + d)) return true
      return false
    }

    const progress = (done: number, current?: string) =>
      this.opts.ui.progress({
        source,
        done,
        total: pending.length,
        running: done < pending.length,
        ...(current ? { current } : {}),
      })

    const update = (activity: StoredActivity) => this.opts.ui.activityUpdated(store.item(activity))

    try {
      for (const [index, activity] of pending.entries()) {
        throwIfCancelled(signal)
        progress(index, activity.name)
        this.log.info(`(${index + 1}/${pending.length}) ${activity.name}`)
        let fit: Buffer
        try {
          fit = await this.fitFor(source, activity, signal)
        } catch (error) {
          if (error instanceof CancelledError || error instanceof AuthRequiredError) throw error
          const permanent = error instanceof UnsupportedOriginalError
          store.setEntry(activity.id, {
            status: permanent ? 'export-failed' : 'failed',
            at: new Date().toISOString(),
            detail: errorMessage(error),
          })
          this.log.error(`${activity.name}: ${errorMessage(error)}`)
          summary.failed++
          update(activity)
          continue
        }

        const start = readFitStartTime(fit)
        if (start !== null && onGarmin(start)) {
          store.setEntry(activity.id, {
            status: 'on-garmin',
            at: new Date().toISOString(),
            detail: 'Already on Garmin Connect',
          })
          this.log.warn(`${activity.name} is already on Garmin Connect — skipped.`)
          summary.skipped++
          update(activity)
          continue
        }

        try {
          const fileName = `${sanitizeFileName(activity.name) || source}-${activity.id}.fit`
          const result = await garmin.uploadFit(fit, fileName)
          const entry = {
            status: result.outcome === 'duplicate' ? ('duplicate' as const) : ('uploaded' as const),
            at: new Date().toISOString(),
            ...(result.activityId ? { garminActivityId: result.activityId } : {}),
          }
          store.setEntry(activity.id, entry)
          if (start !== null) garminStarts.add(start)
          if (result.outcome === 'duplicate') {
            this.log.warn(`${activity.name} was already on Garmin Connect (duplicate).`)
            summary.skipped++
          } else {
            this.log.success(`Uploaded ${activity.name}.`)
            summary.uploaded++
          }
        } catch (error) {
          if (error instanceof AuthRequiredError) throw error
          store.setEntry(activity.id, {
            status: 'failed',
            at: new Date().toISOString(),
            detail: errorMessage(error),
          })
          this.log.error(`Could not upload ${activity.name}: ${errorMessage(error)}`)
          summary.failed++
        }
        update(activity)
        if (index < pending.length - 1) await this.wait(this.delays.upload)
      }
    } finally {
      progress(pending.length)
    }

    const parts = [`${summary.uploaded} uploaded`]
    if (summary.skipped) parts.push(`${summary.skipped} already on Garmin`)
    if (summary.failed) parts.push(`${summary.failed} failed`)
    const message = `${SOURCE_NAMES[source]} sync finished: ${parts.join(', ')}.`
    if (summary.failed) this.log.warn(message)
    else this.log.success(message)
    return summary
  }

  /** The Garmin-ready FIT file for an activity. */
  private async fitFor(
    source: SourceId,
    activity: StoredActivity,
    signal?: AbortSignal,
  ): Promise<Buffer> {
    if (source === 'mywhoosh') {
      if (!activity.fileId) throw new Error('MyWhoosh activity has no file id — refresh the list.')
      const raw = await this.withMyWhoosh(() => this.mywhoosh.downloadFit(activity.fileId!))
      const { fit, report } = fixMyWhooshFit(raw)
      this.log.info(`Fixed FIT: ${describeFix(report)}.`)
      return fit
    }

    const cached = this.stravaCachePath(activity.id)
    if (fs.existsSync(cached)) return fs.readFileSync(cached)

    if (!this.strava.cookieHeader) await this.connect('strava')
    await this.wait(this.delays.stravaExport)
    throwIfCancelled(signal)
    const original = await this.downloadStravaOriginal(activity.id)
    const sport = sportType(activity.sport ?? this.settings.STRAVA_SPORT_TYPE)
    const fit = originalToFit(original, { sport, ...conversionConfig(this.settings) })
    writeFileAtomic(cached, fit)
    this.log.info(`Converted ${original.fileName} to FIT (${sport.label}).`)
    return fit
  }

  private async downloadStravaOriginal(id: string): Promise<OriginalFile> {
    const browser = this.opts.stravaBrowser
    const exportUrl = `${this.strava.base}/activities/${id}/export_original`
    if (!this.opts.stravaBrowserDownloads) {
      try {
        return await this.strava.downloadOriginal(id)
      } catch (error) {
        if (!(error instanceof StravaDownloadBlockedError) || !browser) throw error
        this.log.info('Direct download was refused; retrying through the browser…')
      }
    }
    if (!browser) throw new Error('Strava browser downloads need the desktop app.')
    return browser.download(this.strava.cookieHeader!, exportUrl)
  }
}

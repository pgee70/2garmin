// Strava client. Strava's public API cannot export original files, so — like
// the original exporter — this uses the website's own endpoints with the
// session cookie captured from an interactive login.

import fs from 'node:fs'
import zlib from 'node:zlib'
import type { Endpoints } from '../endpoints'
import {
  AuthRequiredError,
  snippet,
  throwIfCancelled,
  writeFileAtomic,
  type FetchFn,
  type SleepFn,
} from '../util'

export interface StravaListedActivity {
  id: string
  name?: string
  startTime?: string
  distanceMeters?: number
  durationSeconds?: number
  sportType?: string
}

export interface OriginalFile {
  fileName: string
  data: Buffer
}

/** export_original did not return a file (e.g. an interstitial page). */
export class StravaDownloadBlockedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'StravaDownloadBlockedError'
  }
}

export interface StravaClientOptions {
  cookieFile: string
  endpoints: Endpoints
  fetch?: FetchFn
}

const SESSION_EXPIRED = 'Your Strava session has expired. Please connect to Strava again.'

export class StravaClient {
  private cookie: string | null = null
  private readonly fetchFn: FetchFn

  constructor(private readonly opts: StravaClientOptions) {
    this.fetchFn = opts.fetch ?? fetch
  }

  get base(): string {
    return this.opts.endpoints.strava.replace(/\/$/, '')
  }

  get loginUrl(): string {
    return `${this.base}/login`
  }

  get dashboardUrl(): string {
    return `${this.base}/dashboard`
  }

  get cookieHeader(): string | null {
    return this.cookie
  }

  resume(): boolean {
    try {
      this.cookie = fs.readFileSync(this.opts.cookieFile, 'utf8').trim() || null
    } catch {
      this.cookie = null
    }
    return this.cookie !== null
  }

  setCookie(cookie: string): void {
    this.cookie = cookie
    writeFileAtomic(this.opts.cookieFile, cookie)
  }

  logout(): void {
    this.cookie = null
    fs.rmSync(this.opts.cookieFile, { force: true })
  }

  private listUrl(sportType: string, page: number, perPage: number): string {
    const params = new URLSearchParams({
      keywords: '',
      sport_type: sportType,
      tags: '',
      commute: '',
      private_activities: '',
      trainer: '',
      gear: '',
      new_activity_only: 'false',
      order: '',
      page: String(page),
      per_page: String(perPage),
    })
    return `${this.base}/athlete/training_activities?${params}`
  }

  /** True when the cookie authenticates (the list endpoint answers JSON). */
  async validateCookie(cookie: string): Promise<boolean> {
    try {
      const resp = await this.fetchFn(this.listUrl('', 1, 1), {
        headers: { cookie, 'x-requested-with': 'XMLHttpRequest' },
        signal: AbortSignal.timeout(30_000),
      })
      if (resp.status !== 200) return false
      JSON.parse(await resp.text())
      return true
    } catch {
      return false
    }
  }

  /**
   * Lists activities of a sport type, newest first, until an already-known
   * activity is reached (or all pages are read).
   */
  async listActivities(options: {
    sportType: string
    isKnown?: (id: string) => boolean
    onPage?: (fetched: number, total: number) => void
    signal?: AbortSignal
    sleep?: SleepFn
    delayMs?: () => number
    perPage?: number
  }): Promise<StravaListedActivity[]> {
    if (!this.cookie) throw new AuthRequiredError('Not connected to Strava.')
    const perPage = options.perPage ?? 20
    const found: StravaListedActivity[] = []
    const seen = new Set<string>()
    for (let page = 1; ; page++) {
      throwIfCancelled(options.signal)
      if (page > 1 && options.sleep && options.delayMs) await options.sleep(options.delayMs())
      const resp = await this.fetchFn(this.listUrl(options.sportType, page, perPage), {
        headers: { cookie: this.cookie, 'x-requested-with': 'XMLHttpRequest' },
        signal: AbortSignal.timeout(60_000),
      })
      const text = await resp.text()
      if (resp.status === 429)
        throw new Error('Strava rate limit hit (HTTP 429). Wait a few minutes, then try again.')
      if (resp.status === 401 || resp.status === 403) throw new AuthRequiredError(SESSION_EXPIRED)
      if (resp.status !== 200)
        throw new Error(`Strava activity list failed (HTTP ${resp.status}): ${snippet(text)}`)
      let json: { models?: unknown[]; total?: number }
      try {
        json = JSON.parse(text)
      } catch {
        throw new AuthRequiredError(SESSION_EXPIRED)
      }
      const models = json.models ?? []
      let reachedKnown = false
      for (const model of models) {
        const activity = parseModel(model)
        if (!activity || seen.has(activity.id)) continue
        if (options.isKnown?.(activity.id)) {
          reachedKnown = true
          break
        }
        seen.add(activity.id)
        found.push(activity)
      }
      const total = typeof json.total === 'number' ? json.total : 0
      options.onPage?.(found.length, total)
      if (reachedKnown || models.length === 0 || page * perPage >= total) break
    }
    return found
  }

  /** Downloads the original uploaded file with a plain HTTP request. */
  async downloadOriginal(activityId: string): Promise<OriginalFile> {
    if (!this.cookie) throw new AuthRequiredError('Not connected to Strava.')
    const resp = await this.fetchFn(`${this.base}/activities/${activityId}/export_original`, {
      headers: { cookie: this.cookie },
      signal: AbortSignal.timeout(120_000),
    })
    if (resp.status === 429)
      throw new Error('Strava rate limit hit (HTTP 429). Wait a few minutes, then try again.')
    if (resp.status >= 400) throw new Error(`Strava download failed (HTTP ${resp.status})`)
    const disposition = resp.headers.get('content-disposition') ?? ''
    const data = Buffer.from(await resp.arrayBuffer())
    const fileName = fileNameFromDisposition(disposition)
    if (!fileName) {
      if (/\/login\b/.test(resp.url) || /<title>\s*Log In/i.test(data.toString('utf8', 0, 2000))) {
        throw new AuthRequiredError(SESSION_EXPIRED)
      }
      throw new StravaDownloadBlockedError(
        `Strava did not return a file for activity ${activityId}`,
      )
    }
    return normalizeOriginal({ fileName, data })
  }
}

function num(value: unknown): number | undefined {
  const n = typeof value === 'string' ? parseFloat(value) : value
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined
}

/** Parses one entry of Strava's training_activities JSON defensively. */
export function parseModel(model: unknown): StravaListedActivity | null {
  if (!model || typeof model !== 'object') return null
  const m = model as Record<string, unknown>
  if (m.id === undefined || m.id === null) return null
  const activity: StravaListedActivity = { id: String(m.id) }
  if (typeof m.name === 'string' && m.name.trim()) activity.name = m.name.trim()
  const startTime = parseStravaTime(m.start_time) ?? parseEpoch(m.start_date_local_raw)
  if (startTime) activity.startTime = startTime
  const distance = num(m.distance_raw)
  if (distance !== undefined) activity.distanceMeters = distance
  const duration = num(m.elapsed_time_raw) ?? num(m.moving_time_raw)
  if (duration !== undefined) activity.durationSeconds = duration
  const sport = [m.sport_type, m.type].find(v => typeof v === 'string' && v)
  if (typeof sport === 'string') activity.sportType = sport
  return activity
}

function parseStravaTime(value: unknown): string | undefined {
  if (typeof value !== 'string' || !value) return undefined
  // "2024-12-12T06:00:00+0000" → "+00:00"
  const normalized = value.replace(/([+-]\d{2})(\d{2})$/, '$1:$2')
  const ms = Date.parse(normalized)
  return Number.isNaN(ms) ? undefined : new Date(ms).toISOString()
}

function parseEpoch(value: unknown): string | undefined {
  const n = num(value)
  return n === undefined ? undefined : new Date(n * 1000).toISOString()
}

export function fileNameFromDisposition(disposition: string): string | null {
  const star = /filename\*\s*=\s*(?:UTF-8'')?([^;]+)/i.exec(disposition)
  if (star) {
    try {
      return decodeURIComponent(star[1]!.trim().replace(/^"|"$/g, ''))
    } catch {
      /* fall through */
    }
  }
  const plain = /filename\s*=\s*"?([^";]+)"?/i.exec(disposition)
  return plain ? plain[1]!.trim() : null
}

/** Gunzips .gz originals (Strava keeps uploads like activity.fit.gz). */
export function normalizeOriginal(file: OriginalFile): OriginalFile {
  const gzipped = file.data.length > 2 && file.data[0] === 0x1f && file.data[1] === 0x8b
  if (!gzipped) return file
  return { fileName: file.fileName.replace(/\.gz$/i, ''), data: zlib.gunzipSync(file.data) }
}

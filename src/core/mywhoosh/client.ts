// MyWhoosh web API client. Ported from mywhoosh2garmin/mywhoosh/client.go.

import crypto from 'node:crypto'
import fs from 'node:fs'
import type { Endpoints } from '../endpoints'
import {
  AuthRequiredError,
  readJson,
  snippet,
  throwIfCancelled,
  writeJson,
  type FetchFn,
} from '../util'

export interface MyWhooshActivity {
  id: string
  title?: string
  /** Unix seconds. */
  date: number
  activityFileId: string
  /** Kilometres. */
  distance?: number
  /** "hh:mm:ss.fff" */
  rideDuration?: string
  watt?: number
  heartrate?: number
  elevation?: number
  wattPerKg?: number
  routeName?: string
  sportType?: string
  /** "2006-01-02T15:04:05.000Z" */
  startDatetime?: string
}

interface CachedSession {
  access_token: string
  whoosh_id?: string
}

export interface MyWhooshClientOptions {
  /** JSON file where the session token is cached. */
  sessionFile: string
  endpoints: Endpoints
  fetch?: FetchFn
}

export class MyWhooshClient {
  private token: string | null = null
  private readonly fetchFn: FetchFn

  constructor(private readonly opts: MyWhooshClientOptions) {
    this.fetchFn = opts.fetch ?? fetch
  }

  get isAuthenticated(): boolean {
    return this.token !== null
  }

  /** Restores a cached session. Returns false when there is none. */
  resume(): boolean {
    const cached = readJson<CachedSession | null>(this.opts.sessionFile, null)
    this.token = cached?.access_token || null
    return this.token !== null
  }

  logout(): void {
    this.token = null
    fs.rmSync(this.opts.sessionFile, { force: true })
  }

  async login(email: string, password: string): Promise<void> {
    const resp = await this.fetchFn(this.opts.endpoints.mywhooshLogin, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        Username: email,
        Password: password,
        Platform: 'Android',
        Action: 1001,
        CorrelationId: crypto.randomUUID(),
        DeviceId: crypto.randomUUID(),
        Authorization: '',
      }),
      signal: AbortSignal.timeout(30_000),
    })
    const text = await resp.text()
    if (resp.status >= 400)
      throw new Error(`MyWhoosh login failed (HTTP ${resp.status}): ${snippet(text)}`)
    let result: { Success?: boolean; Message?: string; AccessToken?: string; WhooshId?: string }
    try {
      result = JSON.parse(text)
    } catch {
      throw new Error(`MyWhoosh login returned an unexpected response: ${snippet(text)}`)
    }
    if (!result.Success)
      throw new Error(`MyWhoosh login failed: ${result.Message || 'unknown error'}`)
    if (!result.AccessToken) throw new Error('MyWhoosh login failed: no access token in response')
    this.token = result.AccessToken
    const session: CachedSession = { access_token: result.AccessToken }
    if (result.WhooshId) session.whoosh_id = result.WhooshId
    writeJson(this.opts.sessionFile, session)
  }

  /**
   * Activities newest first. With `sinceDays` > 0, paging stops once
   * activities are older than the cutoff.
   */
  async getActivities(
    options: { sinceDays?: number; signal?: AbortSignal } = {},
  ): Promise<MyWhooshActivity[]> {
    const cutoff =
      options.sinceDays && options.sinceDays > 0
        ? Date.now() / 1000 - options.sinceDays * 86400
        : null
    const all: MyWhooshActivity[] = []
    for (let page = 1; page < 1000; page++) {
      throwIfCancelled(options.signal)
      const data = (await this.post('rider/profile/activities', { sortDate: 'DESC', page })) as {
        data?: { results?: unknown[]; totalPages?: number }
      }
      const results = (data.data?.results ?? []).filter(isActivity)
      let reachedCutoff = false
      for (const activity of results) {
        if (cutoff !== null && activity.date < cutoff) {
          reachedCutoff = true
          break
        }
        all.push(activity)
      }
      if (reachedCutoff || page >= (data.data?.totalPages ?? 1) || results.length === 0) break
    }
    return all
  }

  /** Downloads the original FIT file (via the pre-signed URL the API returns). */
  async downloadFit(activityFileId: string): Promise<Buffer> {
    const result = (await this.post('rider/profile/download-activity-file', {
      fileId: activityFileId,
    })) as {
      data?: unknown
    }
    if (typeof result.data !== 'string' || !result.data)
      throw new Error('MyWhoosh returned no download URL')
    const resp = await this.fetchFn(result.data, { signal: AbortSignal.timeout(120_000) })
    if (resp.status >= 400) throw new Error(`MyWhoosh FIT download failed (HTTP ${resp.status})`)
    return Buffer.from(await resp.arrayBuffer())
  }

  private async post(endpoint: string, body: unknown): Promise<unknown> {
    if (!this.token) throw new AuthRequiredError('Not connected to MyWhoosh.')
    const resp = await this.fetchFn(this.opts.endpoints.mywhooshApi + endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.token}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(60_000),
    })
    const text = await resp.text()
    if (resp.status === 401 || resp.status === 403) {
      this.token = null
      throw new AuthRequiredError(
        'Your MyWhoosh session has expired. Please connect to MyWhoosh again.',
      )
    }
    if (resp.status >= 400)
      throw new Error(`MyWhoosh request failed (HTTP ${resp.status}): ${snippet(text)}`)
    try {
      return JSON.parse(text)
    } catch {
      throw new Error(`MyWhoosh returned an unexpected response: ${snippet(text)}`)
    }
  }
}

function isActivity(value: unknown): value is MyWhooshActivity {
  const a = value as MyWhooshActivity
  return (
    !!a &&
    typeof a.id === 'string' &&
    typeof a.activityFileId === 'string' &&
    typeof a.date === 'number'
  )
}

/** "01:31:54.000" → 5514 seconds. */
export function parseRideDuration(value: string | undefined): number | undefined {
  if (!value) return undefined
  const parts = value.split('.')[0]!.split(':').map(Number)
  if (parts.length !== 3 || parts.some(n => Number.isNaN(n))) return undefined
  return parts[0]! * 3600 + parts[1]! * 60 + parts[2]!
}

/** ISO start time of an activity (startDatetime, else the unix date). */
export function activityStartIso(a: MyWhooshActivity): string {
  if (a.startDatetime && !Number.isNaN(Date.parse(a.startDatetime)))
    return new Date(a.startDatetime).toISOString()
  return new Date(a.date * 1000).toISOString()
}

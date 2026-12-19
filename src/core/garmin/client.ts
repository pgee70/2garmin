// Garmin Connect API client: session handling, FIT upload and activity list.
// Ported from mywhoosh2garmin/garmin/client.go via the Strava exporter.

import type { Endpoints } from '../endpoints'
import { garminUrl } from '../endpoints'
import { silentLogger, type Logger } from '../log'
import { AuthRequiredError, snippet, type FetchFn } from '../util'
import { login, refreshOAuth2, type MfaCodeProvider } from './sso'
import {
  deleteTokens,
  hasTokens,
  loadTokens,
  oauth2Expired,
  saveTokens,
  type OAuth1Token,
  type OAuth2Token,
} from './tokens'

export const API_USER_AGENT = 'GCM-iOS-5.19.1.2'

export type UploadOutcome = 'uploaded' | 'duplicate'

export interface UploadResult {
  outcome: UploadOutcome
  /** Garmin activity id, when reported. */
  activityId?: number
}

export interface GarminClientOptions {
  tokenDir: string
  endpoints: Endpoints
  domain?: string
  fetch?: FetchFn
  logger?: Logger
}

export class GarminClient {
  private oauth1: OAuth1Token | null = null
  private oauth2: OAuth2Token | null = null
  private domain: string
  private readonly fetchFn: FetchFn
  private readonly log: Logger

  constructor(private readonly opts: GarminClientOptions) {
    this.domain = opts.domain || 'garmin.com'
    this.fetchFn = opts.fetch ?? fetch
    this.log = opts.logger ?? silentLogger
  }

  get isAuthenticated(): boolean {
    return this.oauth1 !== null
  }

  hasCachedSession(): boolean {
    return hasTokens(this.opts.tokenDir)
  }

  /** Restores the cached session, refreshing OAuth2 if needed. Throws AuthRequiredError otherwise. */
  async resume(): Promise<void> {
    let tokens
    try {
      tokens = loadTokens(this.opts.tokenDir)
    } catch {
      throw new AuthRequiredError('Not connected to Garmin Connect.')
    }
    this.oauth1 = tokens.oauth1
    this.oauth2 = tokens.oauth2
    if (tokens.oauth1.domain) this.domain = tokens.oauth1.domain
    if (!this.oauth2 || oauth2Expired(this.oauth2)) await this.refresh()
  }

  async login(email: string, password: string, mfa?: MfaCodeProvider): Promise<void> {
    const { oauth1, oauth2 } = await login(email, password, this.domain, this.deps(), mfa)
    this.oauth1 = oauth1
    this.oauth2 = oauth2
    saveTokens(this.opts.tokenDir, oauth1, oauth2)
  }

  logout(): void {
    this.oauth1 = null
    this.oauth2 = null
    deleteTokens(this.opts.tokenDir)
  }

  /** Uploads a FIT file. Resolves 'duplicate' when Garmin already has the activity. */
  async uploadFit(data: Uint8Array, fileName: string): Promise<UploadResult> {
    const resp = await this.authorized(token => {
      const form = new FormData()
      form.append('file', new Blob([new Uint8Array(data)]), fileName)
      return this.fetchFn(`${this.api()}/upload-service/upload`, {
        method: 'POST',
        headers: this.headers(token),
        body: form,
        signal: AbortSignal.timeout(120_000),
      })
    })
    return parseUploadResponse(resp.status, await resp.text())
  }

  /**
   * Start times (Unix seconds) of activities on Garmin Connect, newest first.
   * With `since`, only activities on or after that date are listed.
   */
  async getActivityStartTimes(
    options: { since?: Date; onPage?: (count: number) => void } = {},
  ): Promise<number[]> {
    const startTimes: number[] = []
    const limit = 100
    const since = options.since ? `&startDate=${options.since.toISOString().slice(0, 10)}` : ''
    for (let start = 0; ; start += limit) {
      const url = `${this.api()}/activitylist-service/activities/search/activities?start=${start}&limit=${limit}${since}`
      const resp = await this.authorized(token =>
        this.fetchFn(url, { headers: this.headers(token), signal: AbortSignal.timeout(60_000) }),
      )
      const text = await resp.text()
      if (resp.status !== 200)
        throw new Error(`Garmin activity list failed (HTTP ${resp.status}): ${snippet(text)}`)
      const activities = JSON.parse(text) as Array<{ startTimeGMT?: string }>
      for (const a of activities) {
        if (!a.startTimeGMT) continue
        // "yyyy-MM-dd HH:mm:ss" in UTC
        const epoch = Date.parse(`${a.startTimeGMT.replace(' ', 'T')}Z`)
        if (!Number.isNaN(epoch)) startTimes.push(Math.floor(epoch / 1000))
      }
      options.onPage?.(startTimes.length)
      if (activities.length < limit) break
    }
    return startTimes
  }

  /** Best-effort display name of the connected account. */
  async getDisplayName(): Promise<string | undefined> {
    try {
      const resp = await this.authorized(token =>
        this.fetchFn(`${this.api()}/userprofile-service/socialProfile`, {
          headers: this.headers(token),
          signal: AbortSignal.timeout(30_000),
        }),
      )
      if (resp.status !== 200) return undefined
      const profile = (await resp.json()) as {
        fullName?: string
        displayName?: string
        userName?: string
      }
      return profile.fullName || profile.userName || profile.displayName || undefined
    } catch {
      return undefined
    }
  }

  private deps() {
    return { endpoints: this.opts.endpoints, fetch: this.fetchFn }
  }

  private api(): string {
    return garminUrl(this.opts.endpoints, 'connectapi', this.domain)
  }

  private headers(token: OAuth2Token): Record<string, string> {
    return {
      Authorization: `Bearer ${token.access_token}`,
      'User-Agent': API_USER_AGENT,
      'DI-Backend': `connectapi.${this.domain}`,
      NK: 'NT',
    }
  }

  private refreshing: Promise<void> | null = null

  /** Refreshes OAuth2; concurrent callers share one refresh. */
  private refresh(): Promise<void> {
    if (!this.refreshing) {
      this.refreshing = this.doRefresh().finally(() => {
        this.refreshing = null
      })
    }
    return this.refreshing
  }

  private async doRefresh(): Promise<void> {
    if (!this.oauth1) throw new AuthRequiredError('Not connected to Garmin Connect.')
    this.log.info('Refreshing the Garmin session…')
    try {
      this.oauth2 = await refreshOAuth2(this.oauth1, this.deps())
    } catch (error) {
      if (error instanceof Error && /HTTP 401/.test(error.message)) {
        throw new AuthRequiredError(
          'Your Garmin session has expired. Please connect to Garmin again.',
        )
      }
      throw error
    }
    saveTokens(this.opts.tokenDir, null, this.oauth2)
  }

  /** Runs a request with a fresh token, retrying once after a 401. */
  private async authorized(send: (token: OAuth2Token) => Promise<Response>): Promise<Response> {
    if (!this.oauth1) await this.resume()
    if (!this.oauth2 || oauth2Expired(this.oauth2)) await this.refresh()
    let resp = await send(this.oauth2!)
    if (resp.status === 401) {
      await resp.body?.cancel()
      await this.refresh()
      resp = await send(this.oauth2!)
      if (resp.status === 401) {
        await resp.body?.cancel()
        throw new AuthRequiredError(
          'Garmin Connect rejected the session. Please connect to Garmin again.',
        )
      }
    }
    return resp
  }
}

interface UploadResponse {
  detailedImportResult?: {
    successes?: Array<{ internalId?: number }>
    failures?: Array<{ internalId?: number; messages?: Array<{ code?: number; content?: string }> }>
  }
}

export function parseUploadResponse(status: number, body: string): UploadResult {
  let parsed: UploadResponse | undefined
  try {
    parsed = JSON.parse(body) as UploadResponse
  } catch {
    parsed = undefined
  }
  const failures = parsed?.detailedImportResult?.failures ?? []
  const isDuplicate =
    status === 409 ||
    failures.some(f => f.messages?.some(m => m.code === 202 || /duplicate/i.test(m.content ?? '')))
  if (isDuplicate) {
    const id = failures.find(f => f.internalId)?.internalId
    return id ? { outcome: 'duplicate', activityId: id } : { outcome: 'duplicate' }
  }
  if (status >= 400) throw new Error(`Garmin upload failed (HTTP ${status}): ${snippet(body)}`)
  if (failures.length > 0) {
    const messages = failures.flatMap(f => f.messages?.map(m => m.content) ?? []).filter(Boolean)
    throw new Error(`Garmin rejected the file: ${messages.join('; ') || JSON.stringify(failures)}`)
  }
  const id = parsed?.detailedImportResult?.successes?.find(s => s.internalId)?.internalId
  return id ? { outcome: 'uploaded', activityId: id } : { outcome: 'uploaded' }
}

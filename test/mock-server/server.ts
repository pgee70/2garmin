// In-process HTTP server that emulates the MyWhoosh, Strava and Garmin
// endpoints used by 2Garmin. Used by integration-style unit tests and by the
// Playwright end-to-end tests (via TWOGARMIN_ENDPOINTS).

import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { readFitStartTime } from '../../src/core/fit/start-time'
import type { Endpoints } from '../../src/core/endpoints'

export interface MockGarminActivity {
  startTimeGMT: string
  activityId: number
}

export interface MockMyWhooshActivity {
  id: string
  title: string
  date: number
  activityFileId: string
  distance?: number
  rideDuration?: string
  watt?: number
  heartrate?: number
  startDatetime?: string
}

export interface MockStravaActivity {
  id: number
  name: string
  start_time?: string
  distance_raw?: number
  elapsed_time_raw?: number
  sport_type?: string
}

export interface MockState {
  requests: string[]
  garmin: {
    email: string
    password: string
    /** When set, login requires this MFA code. */
    mfaCode: string | null
    accessTokens: Set<string>
    tokenCounter: number
    /** Lifetime (seconds) of issued access tokens. */
    tokenLifetime: number
    /** When true, the OAuth2 exchange fails with 401 (OAuth1 revoked). */
    revoked: boolean
    activities: MockGarminActivity[]
    uploads: { fileName: string; data: Buffer }[]
    /** Number of upcoming uploads that fail with HTTP 500. */
    failUploads: number
    nextActivityId: number
  }
  mywhoosh: {
    email: string
    password: string
    tokens: Set<string>
    pageSize: number
    activities: MockMyWhooshActivity[]
    fitFiles: Record<string, Buffer>
  }
  strava: {
    cookie: string
    perPage: number
    activities: MockStravaActivity[]
    originals: Record<string, { fileName: string; data: Buffer }>
    /** When true, export_original returns an HTML page (simulates fetch being blocked). */
    blockFetchDownloads: boolean
    /** Artificial latency (ms) for export_original, to simulate slow exports. */
    downloadDelayMs: number
  }
}

export function createMockState(): MockState {
  return {
    requests: [],
    garmin: {
      email: 'athlete@example.com',
      password: 'garmin-pass',
      mfaCode: null,
      accessTokens: new Set(),
      tokenCounter: 0,
      tokenLifetime: 3600,
      revoked: false,
      activities: [],
      uploads: [],
      failUploads: 0,
      nextActivityId: 1000,
    },
    mywhoosh: {
      email: 'rider@example.com',
      password: 'whoosh-pass',
      tokens: new Set(),
      pageSize: 2,
      activities: [],
      fitFiles: {},
    },
    strava: {
      cookie: '_strava4_session=valid-session',
      perPage: 20,
      activities: [],
      originals: {},
      blockFetchDownloads: false,
      downloadDelayMs: 0,
    },
  }
}

export interface MockServer {
  url: string
  state: MockState
  endpoints: Endpoints
  close(): Promise<void>
}

const CONSUMER = { consumer_key: 'ck-test', consumer_secret: 'cs-test' }

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', c => chunks.push(c as Buffer))
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function send(
  res: http.ServerResponse,
  status: number,
  body: string | Buffer | object,
  headers: Record<string, string | string[]> = {},
) {
  const isJson = typeof body === 'object' && !Buffer.isBuffer(body)
  const payload = isJson ? JSON.stringify(body) : body
  res.writeHead(status, {
    'content-type': isJson ? 'application/json' : 'text/html; charset=utf-8',
    ...headers,
  })
  res.end(payload)
}

function html(title: string, body = ''): string {
  return `<!DOCTYPE html><html><head><title>${title}</title></head><body>${body}</body></html>`
}

function fitDateString(epochSeconds: number): string {
  return new Date(epochSeconds * 1000).toISOString().replace('T', ' ').slice(0, 19)
}

export async function startMockServer(state: MockState = createMockState()): Promise<MockServer> {
  const server = http.createServer((req, res) => {
    handle(state, req, res, baseUrl).catch(error => {
      send(res, 500, { error: String(error) })
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  const baseUrl = `http://127.0.0.1:${port}`
  return {
    url: baseUrl,
    state,
    endpoints: {
      mywhooshLogin: `${baseUrl}/mywhoosh/login`,
      mywhooshApi: `${baseUrl}/mywhoosh/api/`,
      strava: `${baseUrl}/strava`,
      garminConsumer: `${baseUrl}/garmin-consumer.json`,
      garminHost: `${baseUrl}/garmin-{sub}`,
    },
    close: () =>
      new Promise<void>(resolve => {
        server.closeAllConnections()
        server.close(() => resolve())
      }),
  }
}

async function handle(
  state: MockState,
  req: http.IncomingMessage,
  res: http.ServerResponse,
  baseUrl: string,
): Promise<void> {
  const url = new URL(req.url ?? '/', baseUrl)
  const path = url.pathname
  state.requests.push(`${req.method} ${path}`)
  const cookies = req.headers.cookie ?? ''
  const auth = req.headers.authorization ?? ''

  // ---------------------------------------------------------------- Garmin
  if (path === '/garmin-consumer.json') return send(res, 200, CONSUMER)

  if (path === '/garmin-sso/sso/embed') {
    return send(res, 200, html('GARMIN Authentication Application'), {
      'set-cookie': ['GARMIN-SSO=1; Path=/', 'GARMIN-SSO-CUST-GUID=abc; Path=/'],
    })
  }
  if (path === '/garmin-sso/sso/signin' && req.method === 'GET') {
    if (!cookies.includes('GARMIN-SSO=1')) return send(res, 403, html('Forbidden'))
    return send(
      res,
      200,
      html('GARMIN Authentication Application', '<input name="_csrf" value="csrf-token-1"/>'),
    )
  }
  if (path === '/garmin-sso/sso/signin' && req.method === 'POST') {
    const form = new URLSearchParams((await readBody(req)).toString())
    if (form.get('_csrf') !== 'csrf-token-1') return send(res, 403, html('Forbidden'))
    if (
      form.get('username') !== state.garmin.email ||
      form.get('password') !== state.garmin.password
    ) {
      return send(res, 200, html('GARMIN Authentication Application', 'Invalid sign in'))
    }
    if (state.garmin.mfaCode) {
      return send(res, 302, '', {
        location: `/garmin-sso/sso/verifyMFA/loginEnterMfaCode${url.search}`,
        'set-cookie': 'MFA-PENDING=1; Path=/',
      })
    }
    return send(
      res,
      200,
      html('Success', '<a href="https://sso/embed?ticket=ST-0001-mock">ok</a>"'),
    )
  }
  if (path === '/garmin-sso/sso/verifyMFA/loginEnterMfaCode') {
    if (!cookies.includes('MFA-PENDING=1')) return send(res, 403, html('Forbidden'))
    if (req.method === 'GET') return send(res, 200, html('Enter MFA code for login'))
    const form = new URLSearchParams((await readBody(req)).toString())
    if (form.get('mfa-code') !== state.garmin.mfaCode) {
      return send(res, 200, html('Enter MFA code for login', 'Invalid code'))
    }
    return send(res, 200, html('Success', '<a href="https://sso/embed?ticket=ST-0002-mfa">ok</a>"'))
  }
  if (path === '/garmin-connectapi/oauth-service/oauth/preauthorized') {
    if (
      !auth.startsWith('OAuth ') ||
      !auth.includes(`oauth_consumer_key="${CONSUMER.consumer_key}"`)
    ) {
      return send(res, 401, 'bad oauth')
    }
    if (!url.searchParams.get('ticket')?.startsWith('ST-')) return send(res, 400, 'bad ticket')
    return send(res, 200, 'oauth_token=ot-1&oauth_token_secret=os-1&mfa_token=mfa-1', {
      'content-type': 'text/plain',
    })
  }
  if (path === '/garmin-connectapi/oauth-service/oauth/exchange/user/2.0') {
    if (state.garmin.revoked || !auth.includes('oauth_token="ot-1"'))
      return send(res, 401, 'revoked')
    const token = `at-${++state.garmin.tokenCounter}`
    state.garmin.accessTokens.add(token)
    return send(res, 200, {
      scope: 'CONNECT_READ CONNECT_WRITE',
      jti: `jti-${state.garmin.tokenCounter}`,
      token_type: 'Bearer',
      access_token: token,
      refresh_token: `rt-${state.garmin.tokenCounter}`,
      expires_in: state.garmin.tokenLifetime,
      refresh_token_expires_in: 7200,
    })
  }
  if (path.startsWith('/garmin-connectapi/')) {
    const bearer = auth.replace(/^Bearer /, '')
    if (!state.garmin.accessTokens.has(bearer)) return send(res, 401, { message: 'unauthorized' })

    if (path === '/garmin-connectapi/upload-service/upload' && req.method === 'POST') {
      if (state.garmin.failUploads > 0) {
        state.garmin.failUploads--
        return send(res, 500, { message: 'internal error' })
      }
      const body = await readBody(req)
      const form = await new Response(body, {
        headers: { 'content-type': req.headers['content-type'] ?? '' },
      }).formData()
      const file = form.get('file') as File | null
      if (!file) return send(res, 400, { message: 'no file' })
      const data = Buffer.from(await file.arrayBuffer())
      state.garmin.uploads.push({ fileName: file.name, data })
      const start = readFitStartTime(data)
      if (start === null) {
        return send(res, 202, {
          detailedImportResult: {
            successes: [],
            failures: [{ messages: [{ code: 100, content: 'Invalid file' }] }],
          },
        })
      }
      const existing = state.garmin.activities.find(a => a.startTimeGMT === fitDateString(start))
      if (existing) {
        return send(res, 409, {
          detailedImportResult: {
            successes: [],
            failures: [
              {
                internalId: existing.activityId,
                messages: [{ code: 202, content: 'Duplicate Activity.' }],
              },
            ],
          },
        })
      }
      const activityId = state.garmin.nextActivityId++
      state.garmin.activities.unshift({ startTimeGMT: fitDateString(start), activityId })
      return send(res, 201, {
        detailedImportResult: { successes: [{ internalId: activityId }], failures: [] },
      })
    }
    if (path === '/garmin-connectapi/activitylist-service/activities/search/activities') {
      const start = Number(url.searchParams.get('start') ?? 0)
      const limit = Number(url.searchParams.get('limit') ?? 20)
      const startDate = url.searchParams.get('startDate')
      const list = state.garmin.activities.filter(
        a => !startDate || a.startTimeGMT.slice(0, 10) >= startDate,
      )
      return send(res, 200, list.slice(start, start + limit))
    }
    if (path === '/garmin-connectapi/userprofile-service/socialProfile') {
      return send(res, 200, {
        displayName: 'abc123',
        fullName: 'Test Athlete',
        userName: 'athlete',
      })
    }
  }

  // -------------------------------------------------------------- MyWhoosh
  if (path === '/mywhoosh/login' && req.method === 'POST') {
    const body = JSON.parse((await readBody(req)).toString()) as Record<string, unknown>
    if (body.Action !== 1001 || body.Platform !== 'Android')
      return send(res, 400, { Success: false })
    if (body.Username !== state.mywhoosh.email || body.Password !== state.mywhoosh.password) {
      return send(res, 200, { Success: false, Message: 'Invalid email or password' })
    }
    const token = `mw-${state.mywhoosh.tokens.size + 1}`
    state.mywhoosh.tokens.add(token)
    return send(res, 200, {
      Success: true,
      AccessToken: token,
      RefreshToken: 'r',
      WhooshId: 'whoosh-42',
    })
  }
  if (path.startsWith('/mywhoosh/api/')) {
    const bearer = auth.replace(/^Bearer /, '')
    if (!state.mywhoosh.tokens.has(bearer)) {
      return send(res, 401, {
        error: true,
        code: 401,
        message: 'Unauthorized',
        data: null,
        display: false,
      })
    }
    const body = JSON.parse((await readBody(req)).toString() || '{}') as Record<string, unknown>
    if (path === '/mywhoosh/api/rider/profile/activities') {
      const page = Number(body.page ?? 1)
      const size = state.mywhoosh.pageSize
      const sorted = [...state.mywhoosh.activities].sort((a, b) => b.date - a.date)
      return send(res, 200, {
        error: false,
        data: {
          results: sorted.slice((page - 1) * size, page * size),
          totalPages: Math.max(1, Math.ceil(sorted.length / size)),
        },
      })
    }
    if (path === '/mywhoosh/api/rider/profile/download-activity-file') {
      const fileId = String(body.fileId)
      if (!state.mywhoosh.fitFiles[fileId])
        return send(res, 404, { error: true, message: 'not found' })
      return send(res, 200, {
        error: false,
        data: `${baseUrl}/mywhoosh/s3/${encodeURIComponent(fileId)}.fit?sig=1`,
      })
    }
  }
  if (path.startsWith('/mywhoosh/s3/')) {
    const fileId = decodeURIComponent(path.slice('/mywhoosh/s3/'.length).replace(/\.fit$/, ''))
    const data = state.mywhoosh.fitFiles[fileId]
    if (!data || url.searchParams.get('sig') !== '1') return send(res, 403, 'denied')
    return send(res, 200, data, { 'content-type': 'application/octet-stream' })
  }

  // ---------------------------------------------------------------- Strava
  const stravaAuthed = cookies.split(/;\s*/).includes(state.strava.cookie)
  if (path === '/strava/login') {
    // plain HTTP clients just see the login page (e.g. after an expired session)
    if (!req.headers['user-agent']?.includes('Electron'))
      return send(res, 200, html('Log In | Strava'))
    // in the app's browser window the "user" logs in instantly: set the
    // session cookie and go to the dashboard
    return send(res, 302, '', {
      location: '/strava/dashboard',
      'set-cookie': `${state.strava.cookie}; Path=/`,
    })
  }
  if (path === '/strava/dashboard') return send(res, 200, html('Dashboard | Strava'))
  if (path === '/strava/athlete/training_activities') {
    if (!stravaAuthed || req.headers['x-requested-with'] !== 'XMLHttpRequest') {
      return send(res, 200, html('Log In | Strava'))
    }
    const page = Number(url.searchParams.get('page') ?? 1)
    const perPage = Number(url.searchParams.get('per_page') ?? state.strava.perPage)
    const sport = url.searchParams.get('sport_type')
    const list = state.strava.activities.filter(
      a => !sport || !a.sport_type || a.sport_type === sport,
    )
    return send(res, 200, {
      models: list.slice((page - 1) * perPage, page * perPage),
      page,
      perPage,
      total: list.length,
    })
  }
  const exportMatch = /^\/strava\/activities\/(\d+)\/export_original$/.exec(path)
  if (exportMatch) {
    if (!stravaAuthed) return send(res, 302, '', { location: '/strava/login' })
    const fetchClient = !req.headers['user-agent']?.includes('Electron')
    if (state.strava.blockFetchDownloads && fetchClient)
      return send(res, 200, html('Please wait… | Strava'))
    if (state.strava.downloadDelayMs) {
      await new Promise(resolve => setTimeout(resolve, state.strava.downloadDelayMs))
    }
    const original = state.strava.originals[exportMatch[1]!]
    if (!original) return send(res, 404, html('Not Found'))
    return send(res, 200, original.data, {
      'content-type': 'application/octet-stream',
      'content-disposition': `attachment; filename="${original.fileName}"`,
    })
  }
  const activityMatch = /^\/strava\/activities\/(\d+)$/.exec(path)
  if (activityMatch) {
    const activity = state.strava.activities.find(a => String(a.id) === activityMatch[1])
    return send(
      res,
      200,
      html(activity ? `${activity.name} | Rowing | Strava` : 'Not found | Strava'),
    )
  }

  send(res, 404, { error: `no mock for ${req.method} ${path}` })
}

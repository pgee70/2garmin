import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  fileNameFromDisposition,
  normalizeOriginal,
  parseModel,
  StravaClient,
  StravaDownloadBlockedError,
} from '../../../src/core/strava/client'
import { originalToFit, UnsupportedOriginalError } from '../../../src/core/strava/convert'
import { DEFAULT_SPORT_TYPE, SPORT_TYPES, sportType } from '../../../src/core/strava/sport-types'
import { AuthRequiredError } from '../../../src/core/util'
import { fixture, GOLDEN_OPTIONS, tempDir } from '../../helpers/fixtures'
import { startMockServer, type MockServer } from '../../mock-server/server'

let server: MockServer
let dir: string

beforeEach(async () => {
  server = await startMockServer()
  dir = tempDir()
  for (let i = 0; i < 45; i++) {
    server.state.strava.activities.push({
      id: 9000 - i,
      name: `Row ${i}`,
      start_time: `2026-03-${String(28 - (i % 28)).padStart(2, '0')}T06:00:00+0000`,
      distance_raw: 5000,
      elapsed_time_raw: 1200,
      sport_type: 'Rowing',
    })
  }
  server.state.strava.activities.push({ id: 1, name: 'A run', sport_type: 'Run' })
  server.state.strava.originals['9000'] = {
    fileName: '9000.tcx',
    data: fixture('tcx', 'rowing-indoor.tcx'),
  }
  server.state.strava.originals['8999'] = {
    fileName: 'activity.fit.gz',
    data: zlib.gzipSync(fixture('fit', 'rowing-indoor.golden.fit')),
  }
})

afterEach(async () => {
  await server.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

function client(cookie: string | null = server.state.strava.cookie) {
  const c = new StravaClient({
    cookieFile: path.join(dir, 'cookie.txt'),
    endpoints: server.endpoints,
  })
  if (cookie) c.setCookie(cookie)
  return c
}

describe('StravaClient session', () => {
  it('persists, resumes and clears the cookie', () => {
    const c = client()
    expect(fs.readFileSync(path.join(dir, 'cookie.txt'), 'utf8')).toBe(server.state.strava.cookie)
    const again = new StravaClient({
      cookieFile: path.join(dir, 'cookie.txt'),
      endpoints: server.endpoints,
    })
    expect(again.resume()).toBe(true)
    expect(again.cookieHeader).toBe(server.state.strava.cookie)
    c.logout()
    expect(again.resume()).toBe(false)
  })

  it('validates cookies against the list endpoint', async () => {
    const c = client(null)
    expect(await c.validateCookie(server.state.strava.cookie)).toBe(true)
    expect(await c.validateCookie('_strava4_session=nope')).toBe(false)
    const offline = new StravaClient({
      cookieFile: path.join(dir, 'x'),
      endpoints: { ...server.endpoints, strava: 'http://127.0.0.1:1' },
    })
    expect(await offline.validateCookie('a=b')).toBe(false)
  })

  it('exposes login/dashboard URLs', () => {
    const c = client(null)
    expect(c.loginUrl).toBe(`${server.url}/strava/login`)
    expect(c.dashboardUrl).toBe(`${server.url}/strava/dashboard`)
  })
})

describe('StravaClient.listActivities', () => {
  it('pages through all activities of the sport type', async () => {
    const pages: number[] = []
    const list = await client().listActivities({ sportType: 'Rowing', onPage: n => pages.push(n) })
    expect(list).toHaveLength(45)
    expect(pages).toEqual([20, 40, 45])
    expect(list[0]).toEqual({
      id: '9000',
      name: 'Row 0',
      startTime: '2026-03-28T06:00:00.000Z',
      distanceMeters: 5000,
      durationSeconds: 1200,
      sportType: 'Rowing',
    })
  })

  it('stops at the first known activity', async () => {
    const list = await client().listActivities({
      sportType: 'Rowing',
      isKnown: id => id === '8995',
    })
    expect(list.map(a => a.id)).toEqual(['9000', '8999', '8998', '8997', '8996'])
    expect(server.state.requests.filter(r => r.includes('training_activities'))).toHaveLength(1)
  })

  it('waits between pages', async () => {
    const sleep = vi.fn(async () => {})
    await client().listActivities({ sportType: 'Rowing', sleep, delayMs: () => 5 })
    expect(sleep).toHaveBeenCalledTimes(2)
    expect(sleep).toHaveBeenCalledWith(5)
  })

  it('detects an expired session', async () => {
    await expect(
      client('_strava4_session=expired').listActivities({ sportType: 'Rowing' }),
    ).rejects.toBeInstanceOf(AuthRequiredError)
    await expect(client(null).listActivities({ sportType: 'Rowing' })).rejects.toBeInstanceOf(
      AuthRequiredError,
    )
  })

  it('reports rate limiting and HTTP errors', async () => {
    const fake = (status: number) => vi.fn(async () => new Response('slow down', { status }))
    for (const [status, pattern] of [
      [429, /rate limit/],
      [500, /HTTP 500/],
    ] as const) {
      const c = new StravaClient({
        cookieFile: path.join(dir, 'c'),
        endpoints: server.endpoints,
        fetch: fake(status),
      })
      c.setCookie('a=b')
      await expect(c.listActivities({ sportType: 'Rowing' })).rejects.toThrow(pattern)
    }
    const forbidden = new StravaClient({
      cookieFile: path.join(dir, 'c'),
      endpoints: server.endpoints,
      fetch: fake(403),
    })
    forbidden.setCookie('a=b')
    await expect(forbidden.listActivities({ sportType: 'Rowing' })).rejects.toBeInstanceOf(
      AuthRequiredError,
    )
  })
})

describe('StravaClient.downloadOriginal', () => {
  it('downloads TCX originals with their file name', async () => {
    const file = await client().downloadOriginal('9000')
    expect(file.fileName).toBe('9000.tcx')
    expect(file.data.equals(fixture('tcx', 'rowing-indoor.tcx'))).toBe(true)
  })

  it('gunzips compressed originals', async () => {
    const file = await client().downloadOriginal('8999')
    expect(file.fileName).toBe('activity.fit')
    expect(file.data.equals(fixture('fit', 'rowing-indoor.golden.fit'))).toBe(true)
  })

  it('distinguishes expired sessions, blocked downloads and missing files', async () => {
    await expect(client('_strava4_session=old').downloadOriginal('9000')).rejects.toBeInstanceOf(
      AuthRequiredError,
    )
    server.state.strava.blockFetchDownloads = true
    await expect(client().downloadOriginal('9000')).rejects.toBeInstanceOf(
      StravaDownloadBlockedError,
    )
    server.state.strava.blockFetchDownloads = false
    await expect(client().downloadOriginal('42')).rejects.toThrow(/HTTP 404/)
    await expect(client(null).downloadOriginal('9000')).rejects.toBeInstanceOf(AuthRequiredError)
  })
})

describe('Strava helpers', () => {
  it('parses list models defensively', () => {
    expect(parseModel(null)).toBeNull()
    expect(parseModel({ name: 'no id' })).toBeNull()
    expect(
      parseModel({
        id: 5,
        name: '  ',
        start_date_local_raw: 1_800_000_000,
        moving_time_raw: '60',
        type: 'Run',
      }),
    ).toEqual({
      id: '5',
      startTime: '2027-01-15T08:00:00.000Z',
      durationSeconds: 60,
      sportType: 'Run',
    })
    expect(parseModel({ id: 6, start_time: 'garbage', distance_raw: 'x' })).toEqual({ id: '6' })
  })

  it('parses content-disposition file names', () => {
    expect(fileNameFromDisposition('attachment; filename="a b.tcx"')).toBe('a b.tcx')
    expect(fileNameFromDisposition('attachment; filename=plain.fit')).toBe('plain.fit')
    expect(fileNameFromDisposition("attachment; filename*=UTF-8''Morning%20Row.tcx")).toBe(
      'Morning Row.tcx',
    )
    expect(fileNameFromDisposition('inline')).toBeNull()
  })

  it('leaves uncompressed originals alone', () => {
    const file = { fileName: 'a.tcx', data: Buffer.from('<x/>') }
    expect(normalizeOriginal(file)).toBe(file)
  })

  it('maps sport types with a Rowing fallback', () => {
    expect(SPORT_TYPES.length).toBeGreaterThan(50)
    expect(sportType('Run')).toMatchObject({ fitSport: 1, fitSubSport: 0 })
    expect(sportType('Nonsense').stravaType).toBe(DEFAULT_SPORT_TYPE)
    expect(sportType(undefined)).toMatchObject({ fitSport: 4, fitSubSport: 14 })
  })
})

describe('originalToFit', () => {
  const opts = { ...GOLDEN_OPTIONS, sport: sportType('Rowing') }

  it('passes FIT files through and converts TCX', () => {
    const fit = fixture('fit', 'rowing-indoor.golden.fit')
    expect(originalToFit({ fileName: 'x.fit', data: fit }, opts)).toBe(fit)
    expect(originalToFit({ fileName: 'noext', data: fit }, opts)).toBe(fit)
    const converted = originalToFit(
      { fileName: 'x.tcx', data: fixture('tcx', 'rowing-indoor.tcx') },
      opts,
    )
    expect(converted.equals(fit)).toBe(true)
  })

  it('rejects unsupported and broken originals permanently', () => {
    expect(() => originalToFit({ fileName: 'x.gpx', data: Buffer.from('<gpx/>') }, opts)).toThrow(
      UnsupportedOriginalError,
    )
    expect(() => originalToFit({ fileName: 'x.fit', data: Buffer.from('nope') }, opts)).toThrow(
      /not a valid FIT/,
    )
    expect(() => originalToFit({ fileName: 'x.tcx', data: Buffer.from('<nope/>') }, opts)).toThrow(
      /Could not convert/,
    )
  })
})

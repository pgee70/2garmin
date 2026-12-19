import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  activityStartIso,
  MyWhooshClient,
  parseRideDuration,
} from '../../../src/core/mywhoosh/client'
import { AuthRequiredError } from '../../../src/core/util'
import { fixture, tempDir } from '../../helpers/fixtures'
import { startMockServer, type MockServer } from '../../mock-server/server'

let server: MockServer
let dir: string
const now = Math.floor(Date.now() / 1000)

function seed() {
  for (let i = 0; i < 5; i++) {
    server.state.mywhoosh.activities.push({
      id: `act-${i}`,
      title: `Ride ${i}`,
      date: now - i * 3 * 86400,
      activityFileId: `file-${i}`,
      distance: 20 + i,
      rideDuration: '01:00:00.000',
      watt: 200,
      heartrate: 140,
    })
    server.state.mywhoosh.fitFiles[`file-${i}`] = fixture('fit', 'mywhoosh-sample.fit')
  }
}

beforeEach(async () => {
  server = await startMockServer()
  dir = tempDir()
  seed()
})

afterEach(async () => {
  await server.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

const client = () =>
  new MyWhooshClient({ sessionFile: path.join(dir, 'session.json'), endpoints: server.endpoints })

describe('MyWhooshClient', () => {
  it('logs in and caches the session', async () => {
    const c = client()
    expect(c.resume()).toBe(false)
    await c.login('rider@example.com', 'whoosh-pass')
    expect(c.isAuthenticated).toBe(true)
    const again = client()
    expect(again.resume()).toBe(true)
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'session.json'), 'utf8'))).toEqual({
      access_token: 'mw-1',
      whoosh_id: 'whoosh-42',
    })
  })

  it('reports login failures', async () => {
    await expect(client().login('rider@example.com', 'nope')).rejects.toThrow(
      /Invalid email or password/,
    )
    const broken = new MyWhooshClient({
      sessionFile: path.join(dir, 's.json'),
      endpoints: { ...server.endpoints, mywhooshLogin: `${server.url}/strava/dashboard` },
    })
    await expect(broken.login('a', 'b')).rejects.toThrow(/HTTP 404|unexpected response/)
  })

  it('lists all activities across pages, newest first', async () => {
    const c = client()
    await c.login('rider@example.com', 'whoosh-pass')
    const all = await c.getActivities()
    expect(all.map(a => a.id)).toEqual(['act-0', 'act-1', 'act-2', 'act-3', 'act-4'])
  })

  it('stops paging at the day cutoff', async () => {
    const c = client()
    await c.login('rider@example.com', 'whoosh-pass')
    const recent = await c.getActivities({ sinceDays: 4 })
    expect(recent.map(a => a.id)).toEqual(['act-0', 'act-1'])
    const pageRequests = server.state.requests.filter(r => r.endsWith('/rider/profile/activities'))
    expect(pageRequests.length).toBe(2) // page 3 never requested
  })

  it('honours cancellation', async () => {
    const c = client()
    await c.login('rider@example.com', 'whoosh-pass')
    const controller = new AbortController()
    controller.abort()
    await expect(c.getActivities({ signal: controller.signal })).rejects.toThrow(/Cancelled/)
  })

  it('downloads FIT files via the pre-signed URL', async () => {
    const c = client()
    await c.login('rider@example.com', 'whoosh-pass')
    const data = await c.downloadFit('file-1')
    expect(data.equals(fixture('fit', 'mywhoosh-sample.fit'))).toBe(true)
    await expect(c.downloadFit('missing')).rejects.toThrow(/HTTP 404/)
  })

  it('raises AuthRequiredError on an expired token and when not logged in', async () => {
    fs.writeFileSync(path.join(dir, 'session.json'), JSON.stringify({ access_token: 'expired' }))
    const c = client()
    c.resume()
    await expect(c.getActivities()).rejects.toBeInstanceOf(AuthRequiredError)
    expect(c.isAuthenticated).toBe(false)
    await expect(client().downloadFit('x')).rejects.toBeInstanceOf(AuthRequiredError)
  })

  it('logs out', async () => {
    const c = client()
    await c.login('rider@example.com', 'whoosh-pass')
    c.logout()
    expect(c.isAuthenticated).toBe(false)
    expect(fs.existsSync(path.join(dir, 'session.json'))).toBe(false)
  })
})

describe('helpers', () => {
  it('parses ride durations', () => {
    expect(parseRideDuration('01:31:54.000')).toBe(5514)
    expect(parseRideDuration('00:45:00')).toBe(2700)
    expect(parseRideDuration('bad')).toBeUndefined()
    expect(parseRideDuration(undefined)).toBeUndefined()
  })

  it('derives ISO start times', () => {
    expect(
      activityStartIso({
        id: 'a',
        date: 0,
        activityFileId: 'f',
        startDatetime: '2026-11-02T06:30:00.000Z',
      }),
    ).toBe('2026-11-02T06:30:00.000Z')
    expect(activityStartIso({ id: 'a', date: 1_800_000_000, activityFileId: 'f' })).toBe(
      '2027-01-15T08:00:00.000Z',
    )
  })
})

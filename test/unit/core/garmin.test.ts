import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GarminClient, parseUploadResponse } from '../../../src/core/garmin/client'
import { GarminLoginError, login } from '../../../src/core/garmin/sso'
import {
  hasTokens,
  loadTokens,
  oauth2Expired,
  saveTokens,
  type OAuth2Token,
} from '../../../src/core/garmin/tokens'
import { AuthRequiredError } from '../../../src/core/util'
import { fixture, tempDir } from '../../helpers/fixtures'
import { startMockServer, type MockServer } from '../../mock-server/server'

let server: MockServer
let dir: string

beforeEach(async () => {
  server = await startMockServer()
  dir = tempDir()
})

afterEach(async () => {
  await server.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

function client() {
  return new GarminClient({ tokenDir: dir, endpoints: server.endpoints })
}

describe('Garmin SSO login', () => {
  it('logs in without MFA and caches tokens', async () => {
    const c = client()
    await c.login('athlete@example.com', 'garmin-pass')
    expect(c.isAuthenticated).toBe(true)
    const { oauth1, oauth2 } = loadTokens(dir)
    expect(oauth1).toMatchObject({
      oauth_token: 'ot-1',
      oauth_token_secret: 'os-1',
      mfa_token: 'mfa-1',
    })
    expect(oauth2?.access_token).toBe('at-1')
    expect(oauth2!.expires_at).toBeGreaterThan(Date.now() / 1000)
    // token files are private
    expect(fs.statSync(path.join(dir, 'oauth1_token.json')).mode & 0o777).toBe(0o600)
  })

  it('follows the MFA redirect, keeps cookies and asks for the code', async () => {
    server.state.garmin.mfaCode = '123456'
    const mfa = vi.fn(async () => ' 123456 ')
    const c = client()
    await c.login('athlete@example.com', 'garmin-pass', mfa)
    expect(mfa).toHaveBeenCalledOnce()
    expect(c.isAuthenticated).toBe(true)
  })

  it('fails with a helpful message on a wrong MFA code', async () => {
    server.state.garmin.mfaCode = '123456'
    await expect(
      client().login('athlete@example.com', 'garmin-pass', async () => '000000'),
    ).rejects.toThrow(/Enter MFA code/)
  })

  it('fails when MFA is cancelled or not possible', async () => {
    server.state.garmin.mfaCode = '123456'
    await expect(
      client().login('athlete@example.com', 'garmin-pass', async () => ''),
    ).rejects.toThrow(/cancelled/)
    await expect(client().login('athlete@example.com', 'garmin-pass')).rejects.toThrow(/MFA code/)
  })

  it('rejects bad credentials', async () => {
    await expect(client().login('athlete@example.com', 'wrong')).rejects.toBeInstanceOf(
      GarminLoginError,
    )
    expect(hasTokens(dir)).toBe(false)
  })

  it('reports HTTP errors and missing pieces', async () => {
    const endpoints = { ...server.endpoints, garminConsumer: `${server.url}/nope` }
    await expect(login('a', 'b', 'garmin.com', { endpoints })).rejects.toThrow(/consumer/)
    const noCsrf = { ...server.endpoints, garminHost: `${server.url}/strava` }
    await expect(login('a', 'b', 'garmin.com', { endpoints: noCsrf })).rejects.toThrow(
      /SSO HTTP 404|CSRF/,
    )
  })
})

describe('GarminClient session', () => {
  it('requires a connection when no tokens are cached', async () => {
    await expect(client().resume()).rejects.toBeInstanceOf(AuthRequiredError)
  })

  it('resumes and refreshes an expired OAuth2 token with the OAuth1 token', async () => {
    await client().login('athlete@example.com', 'garmin-pass')
    const { oauth2 } = loadTokens(dir)
    saveTokens(dir, null, { ...oauth2!, expires_at: 1 })
    const c = client()
    await c.resume()
    expect(loadTokens(dir).oauth2?.access_token).toBe('at-2')
  })

  it('turns a revoked OAuth1 token into AuthRequiredError', async () => {
    await client().login('athlete@example.com', 'garmin-pass')
    const { oauth2 } = loadTokens(dir)
    saveTokens(dir, null, { ...oauth2!, expires_at: 1 })
    server.state.garmin.revoked = true
    await expect(client().resume()).rejects.toBeInstanceOf(AuthRequiredError)
  })

  it('retries once after a 401', async () => {
    const c = client()
    await c.login('athlete@example.com', 'garmin-pass')
    server.state.garmin.accessTokens.clear() // server-side invalidation
    expect(await c.getActivityStartTimes()).toEqual([])
    expect(server.state.garmin.tokenCounter).toBe(2)
  })

  it('asks to reconnect when the session is still rejected after a refresh', async () => {
    const c = client()
    await c.login('athlete@example.com', 'garmin-pass')
    const realFetch = globalThis.fetch
    const rejecting = new GarminClient({
      tokenDir: dir,
      endpoints: server.endpoints,
      fetch: async (input, init) =>
        String(input).includes('/activitylist-service/')
          ? new Response('no', { status: 401 })
          : realFetch(input, init),
    })
    await expect(rejecting.getActivityStartTimes()).rejects.toBeInstanceOf(AuthRequiredError)
  })

  it('logs out by deleting the cached tokens', async () => {
    const c = client()
    await c.login('athlete@example.com', 'garmin-pass')
    expect(c.hasCachedSession()).toBe(true)
    c.logout()
    expect(c.hasCachedSession()).toBe(false)
    expect(c.isAuthenticated).toBe(false)
  })

  it('fetches the display name (best effort)', async () => {
    const c = client()
    await c.login('athlete@example.com', 'garmin-pass')
    expect(await c.getDisplayName()).toBe('Test Athlete')
    const fresh = new GarminClient({ tokenDir: tempDir(), endpoints: server.endpoints })
    expect(await fresh.getDisplayName()).toBeUndefined()
  })
})

describe('GarminClient uploads and activity list', () => {
  it('uploads, then detects duplicates', async () => {
    const c = client()
    await c.login('athlete@example.com', 'garmin-pass')
    const fit = fixture('fit', 'rowing-indoor.golden.fit')
    expect(await c.uploadFit(fit, 'row.fit')).toEqual({ outcome: 'uploaded', activityId: 1000 })
    expect(server.state.garmin.uploads[0]!.fileName).toBe('row.fit')
    expect(server.state.garmin.uploads[0]!.data.equals(fit)).toBe(true)
    expect(await c.uploadFit(fit, 'row.fit')).toEqual({ outcome: 'duplicate', activityId: 1000 })
  })

  it('surfaces server errors and import failures', async () => {
    const c = client()
    await c.login('athlete@example.com', 'garmin-pass')
    server.state.garmin.failUploads = 1
    await expect(c.uploadFit(fixture('fit', 'rowing-indoor.golden.fit'), 'a.fit')).rejects.toThrow(
      /HTTP 500/,
    )
    await expect(c.uploadFit(Buffer.from('not a fit'), 'b.fit')).rejects.toThrow(/Invalid file/)
  })

  it('lists start times across pages and filters by date', async () => {
    const c = client()
    await c.login('athlete@example.com', 'garmin-pass')
    for (let i = 0; i < 230; i++) {
      const t = Date.parse('2026-01-01T00:00:00Z') + i * 86400_000
      server.state.garmin.activities.push({
        startTimeGMT: new Date(t).toISOString().replace('T', ' ').slice(0, 19),
        activityId: i,
      })
    }
    server.state.garmin.activities.push({ startTimeGMT: 'garbage', activityId: -1 })
    const pages: number[] = []
    const all = await c.getActivityStartTimes({ onPage: n => pages.push(n) })
    expect(all).toHaveLength(230)
    expect(pages).toEqual([100, 200, 230])
    expect(all[0]).toBe(Date.parse('2026-01-01T00:00:00Z') / 1000)
    const recent = await c.getActivityStartTimes({ since: new Date('2026-08-01T00:00:00Z') })
    expect(recent.length).toBe(230 - 212)
  })
})

describe('parseUploadResponse', () => {
  it('handles the documented response shapes', () => {
    expect(
      parseUploadResponse(
        201,
        '{"detailedImportResult":{"successes":[{"internalId":5}],"failures":[]}}',
      ),
    ).toEqual({
      outcome: 'uploaded',
      activityId: 5,
    })
    expect(parseUploadResponse(200, 'OK')).toEqual({ outcome: 'uploaded' })
    expect(parseUploadResponse(409, '')).toEqual({ outcome: 'duplicate' })
    expect(
      parseUploadResponse(
        202,
        '{"detailedImportResult":{"failures":[{"messages":[{"code":202,"content":"Duplicate Activity."}]}]}}',
      ),
    ).toEqual({ outcome: 'duplicate' })
    expect(() => parseUploadResponse(500, 'boom')).toThrow(/HTTP 500/)
    expect(() =>
      parseUploadResponse(202, '{"detailedImportResult":{"failures":[{"x":1}]}}'),
    ).toThrow(/rejected/)
  })
})

describe('tokens', () => {
  it('computes expiry with a safety margin', () => {
    const now = Date.parse('2026-01-01T00:00:00Z')
    const token = { expires_at: now / 1000 + 30 } as OAuth2Token
    expect(oauth2Expired(token, now)).toBe(true)
    expect(oauth2Expired({ ...token, expires_at: now / 1000 + 600 }, now)).toBe(false)
  })

  it('rejects invalid cached tokens and tolerates a missing OAuth2 token', () => {
    fs.writeFileSync(path.join(dir, 'oauth1_token.json'), '{}')
    expect(() => loadTokens(dir)).toThrow(/invalid/)
    fs.writeFileSync(
      path.join(dir, 'oauth1_token.json'),
      '{"oauth_token":"a","oauth_token_secret":"b"}',
    )
    expect(loadTokens(dir).oauth2).toBeNull()
    fs.writeFileSync(path.join(dir, 'oauth2_token.json'), '{}')
    expect(loadTokens(dir).oauth2).toBeNull()
  })
})

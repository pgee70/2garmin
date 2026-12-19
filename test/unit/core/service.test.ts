import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SettingsStore } from '../../../src/core/config/settings'
import { migrateLegacy } from '../../../src/core/migrate'
import { decodeFit, encodeFit, getNumber, setField } from '../../../src/core/fit/codec'
import { MESG } from '../../../src/core/fit/profile'
import { readFitStartTime } from '../../../src/core/fit/start-time'
import { MemoryLogger } from '../../../src/core/log'
import { SyncService, type StravaBrowser, type UiBridge } from '../../../src/core/sync/service'
import { AuthRequiredError, CancelledError } from '../../../src/core/util'
import type {
  ActivityItem,
  Connections,
  Progress,
  PromptRequest,
  SettingsValues,
} from '../../../src/shared/types'
import { fixture, tempDir } from '../../helpers/fixtures'
import { startMockServer, type MockServer } from '../../mock-server/server'

let server: MockServer
let dir: string

class FakeUi implements UiBridge {
  answers: (string | null)[] = []
  prompts: Omit<PromptRequest, 'id'>[] = []
  progressEvents: Progress[] = []
  updates: ActivityItem[] = []
  connectionEvents: Connections[] = []
  async prompt(request: Omit<PromptRequest, 'id'>) {
    this.prompts.push(request)
    return this.answers.length ? this.answers.shift()! : null
  }
  progress(p: Progress) {
    this.progressEvents.push(p)
  }
  activityUpdated(item: ActivityItem) {
    this.updates.push(item)
  }
  connectionsChanged(c: Connections) {
    this.connectionEvents.push(c)
  }
}

/** Browser stand-in: "logs in" instantly and downloads with an Electron UA. */
function fakeBrowser(srv: MockServer): StravaBrowser & { downloads: string[] } {
  const downloads: string[] = []
  return {
    downloads,
    async login(_loginUrl, _dashboard, validate) {
      const cookie = srv.state.strava.cookie
      if (!(await validate(cookie))) throw new Error('invalid')
      return cookie
    },
    async download(cookie, exportUrl) {
      downloads.push(exportUrl)
      const resp = await fetch(exportUrl, { headers: { cookie, 'user-agent': 'Electron' } })
      const name = /filename="([^"]+)"/.exec(resp.headers.get('content-disposition') ?? '')![1]!
      return { fileName: name, data: Buffer.from(await resp.arrayBuffer()) }
    },
  }
}

async function makeService(
  opts: { saved?: SettingsValues; browser?: StravaBrowser; browserDownloads?: boolean } = {},
) {
  const ui = new FakeUi()
  const logger = new MemoryLogger()
  const settings = new SettingsStore({ file: path.join(dir, 'settings.json') })
  if (opts.saved) await settings.save(opts.saved)
  const service = new SyncService({
    dataDir: dir,
    settings,
    endpoints: server.endpoints,
    ui,
    logger,
    sleep: async () => {},
    ...(opts.browser ? { stravaBrowser: opts.browser } : {}),
    ...(opts.browserDownloads ? { stravaBrowserDownloads: true } : {}),
  })
  return { service, ui, logger, settings }
}

const CREDS = {
  GARMIN_EMAIL: 'athlete@example.com',
  GARMIN_PASSWORD: 'garmin-pass',
  MYWHOOSH_EMAIL: 'rider@example.com',
  MYWHOOSH_PASSWORD: 'whoosh-pass',
}

function seedMyWhoosh(count = 3) {
  const base = Date.parse('2026-11-02T06:30:00Z') / 1000
  const now = Math.floor(Date.now() / 1000)
  for (let i = 0; i < count; i++) {
    server.state.mywhoosh.activities.push({
      id: `mw-${i}`,
      title: `Whoosh ${i}`,
      date: now - i * 86400,
      startDatetime: new Date((base - i * 86400) * 1000).toISOString(),
      activityFileId: `f-${i}`,
      distance: 30.5,
      rideDuration: '01:00:00.000',
      watt: 210.4,
      heartrate: 141.6,
    })
  }
  // every activity downloads the same sample → identical start times;
  // give each a distinct file by shifting its start time
  for (let i = 0; i < count; i++) {
    const file = decodeFit(fixture('fit', 'mywhoosh-sample.fit'))
    for (const m of file.messages) {
      if (m.global === MESG.session) setField(m, 2, 0x86, getNumber(m, 2)! - i * 86400)
    }
    server.state.mywhoosh.fitFiles[`f-${i}`] = encodeFit(file)
  }
}

beforeEach(async () => {
  server = await startMockServer()
  dir = tempDir()
})

afterEach(async () => {
  await server.close()
  fs.rmSync(dir, { recursive: true, force: true })
})

describe('connections', () => {
  it('starts disconnected and connects Garmin with prompted credentials + MFA', async () => {
    server.state.garmin.mfaCode = '654321'
    const { service, ui, settings, logger } = await makeService()
    expect(service.connections()).toEqual({
      garmin: { connected: false },
      mywhoosh: { connected: false },
      strava: { connected: false },
    })
    ui.answers = ['athlete@example.com', 'garmin-pass', '654321']
    await service.connectGarmin()
    expect(ui.prompts.map(p => p.kind)).toEqual(['text', 'password', 'code'])
    expect(settings.get('GARMIN_EMAIL')).toBe('athlete@example.com')
    expect(settings.get('GARMIN_PASSWORD')).toBe('') // prompted passwords are not stored
    expect(service.connections().garmin).toEqual({ connected: true, account: 'Test Athlete' })
    expect(ui.connectionEvents.at(-1)!.garmin.connected).toBe(true)
    expect(logger.entries().some(e => e.level === 'success')).toBe(true)

    service.disconnectGarmin()
    expect(service.connections().garmin.connected).toBe(false)
  })

  it('cancels when a prompt is dismissed', async () => {
    const { service } = await makeService()
    await expect(service.connectGarmin()).rejects.toBeInstanceOf(CancelledError)
  })

  it('connects and disconnects MyWhoosh using configured credentials', async () => {
    const { service } = await makeService({ saved: CREDS })
    await service.connect('mywhoosh')
    expect(service.connections().mywhoosh).toEqual({
      connected: true,
      account: 'rider@example.com',
    })
    service.disconnect('mywhoosh')
    expect(service.connections().mywhoosh.connected).toBe(false)
  })

  it('connects Strava through the browser and requires it', async () => {
    const browser = fakeBrowser(server)
    const { service } = await makeService({ browser })
    await service.connect('strava')
    expect(service.connections().strava.connected).toBe(true)
    service.disconnect('strava')
    expect(service.connections().strava.connected).toBe(false)
    await expect((await makeService()).service.connect('strava')).rejects.toThrow(/desktop app/)
  })
})

describe('reload after an import', () => {
  it('picks up ledger entries and sessions written by the importer', async () => {
    seedMyWhoosh(1)
    const { service, settings } = await makeService({ saved: CREDS })
    await service.refresh('mywhoosh')
    expect(service.list('mywhoosh')[0]!.status).toBe('new')
    service.disconnect('mywhoosh')

    const legacy = path.join(dir, 'legacy')
    fs.mkdirSync(legacy)
    fs.writeFileSync(
      path.join(legacy, 'synced.json'),
      JSON.stringify({ 'mw-0': '2026-01-01T00:00:00Z' }),
    )
    fs.writeFileSync(
      path.join(legacy, 'mywhoosh_token.json'),
      JSON.stringify({ access_token: 'mw-1' }),
    )
    migrateLegacy({ dataDir: dir, settings, mywhoosh2garminDir: legacy })

    service.reload()
    expect(service.list('mywhoosh')[0]!.status).toBe('uploaded')
    expect(service.connections().mywhoosh.connected).toBe(true)
    // a later write keeps the imported entries
    service.reset('mywhoosh', ['nothing'])
    expect(service.list('mywhoosh')[0]!.status).toBe('uploaded')
  })
})

describe('MyWhoosh sync', () => {
  it('refreshes, uploads fixed FIT files and records the ledger', async () => {
    seedMyWhoosh(3)
    const { service, ui } = await makeService({ saved: CREDS })
    const items = await service.refresh('mywhoosh')
    expect(items.map(i => i.id)).toEqual(['mw-0', 'mw-1', 'mw-2'])
    expect(items[0]).toMatchObject({
      source: 'mywhoosh',
      name: 'Whoosh 0',
      status: 'new',
      distanceMeters: 30500,
      durationSeconds: 3600,
      avgPower: 210,
      avgHeartRate: 142,
    })

    const summary = await service.upload('mywhoosh', ['mw-0', 'mw-1'])
    expect(summary).toEqual({ uploaded: 2, skipped: 0, failed: 0 })
    expect(server.state.garmin.uploads).toHaveLength(2)
    const uploaded = decodeFit(server.state.garmin.uploads[0]!.data)
    const fileId = uploaded.messages.find(m => m.global === MESG.fileId)!
    expect(getNumber(fileId, 1)).toBe(1) // spoofed to Garmin
    expect(server.state.garmin.uploads[0]!.fileName).toBe('Whoosh 0-mw-0.fit')
    expect(service.list('mywhoosh').map(i => i.status)).toEqual(['uploaded', 'uploaded', 'new'])
    expect(ui.updates.map(u => u.status)).toEqual(['uploaded', 'uploaded'])
    expect(ui.progressEvents.at(-1)).toMatchObject({ done: 2, total: 2, running: false })

    // already-synced items are skipped without contacting Garmin
    const again = await service.upload('mywhoosh', ['mw-0'])
    expect(again).toEqual({ uploaded: 0, skipped: 1, failed: 0 })
  })

  it('skips activities whose start time is already on Garmin', async () => {
    seedMyWhoosh(1)
    const start = readFitStartTime(server.state.mywhoosh.fitFiles['f-0']!)!
    server.state.garmin.activities.push({
      startTimeGMT: new Date((start + 1) * 1000).toISOString().replace('T', ' ').slice(0, 19),
      activityId: 7,
    })
    const { service } = await makeService({ saved: CREDS })
    await service.refresh('mywhoosh')
    expect(await service.upload('mywhoosh', ['mw-0'])).toEqual({
      uploaded: 0,
      skipped: 1,
      failed: 0,
    })
    expect(server.state.garmin.uploads).toHaveLength(0)
    expect(service.list('mywhoosh')[0]!.status).toBe('on-garmin')
  })

  it('records duplicates reported by Garmin', async () => {
    seedMyWhoosh(1)
    const { service } = await makeService({ saved: CREDS })
    await service.refresh('mywhoosh')
    // Garmin has it, but the list lookup (date-filtered) misses it
    const start = readFitStartTime(server.state.mywhoosh.fitFiles['f-0']!)!
    vi.spyOn(Object.getPrototypeOf(service['garmin']()), 'getActivityStartTimes').mockResolvedValue(
      [],
    )
    server.state.garmin.activities.push({
      startTimeGMT: new Date(start * 1000).toISOString().replace('T', ' ').slice(0, 19),
      activityId: 99,
    })
    expect(await service.upload('mywhoosh', ['mw-0'])).toEqual({
      uploaded: 0,
      skipped: 1,
      failed: 0,
    })
    expect(service.list('mywhoosh')[0]!.status).toBe('duplicate')
  })

  it('marks failures, keeps going and allows a retry after reset', async () => {
    seedMyWhoosh(2)
    server.state.garmin.failUploads = 1
    const { service, logger } = await makeService({ saved: CREDS })
    await service.refresh('mywhoosh')
    expect(await service.upload('mywhoosh', ['mw-0', 'mw-1'])).toEqual({
      uploaded: 1,
      skipped: 0,
      failed: 1,
    })
    const failed = service.list('mywhoosh').find(i => i.id === 'mw-0')!
    expect(failed.status).toBe('failed')
    expect(failed.statusDetail).toMatch(/HTTP 500/)
    expect(logger.entries().at(-1)!.level).toBe('warn')
    // failed items are retried by a later upload
    expect(await service.upload('mywhoosh', ['mw-0'])).toEqual({
      uploaded: 1,
      skipped: 0,
      failed: 0,
    })
    service.reset('mywhoosh', ['mw-0'])
    expect(service.list('mywhoosh').find(i => i.id === 'mw-0')!.status).toBe('new')
  })

  it('records download failures', async () => {
    seedMyWhoosh(1)
    delete server.state.mywhoosh.fitFiles['f-0']
    const { service } = await makeService({ saved: CREDS })
    await service.refresh('mywhoosh')
    expect((await service.upload('mywhoosh', ['mw-0'])).failed).toBe(1)
    expect(service.list('mywhoosh')[0]!.status).toBe('failed')
  })

  it('re-logs in to MyWhoosh when the session expired', async () => {
    seedMyWhoosh(1)
    fs.mkdirSync(path.join(dir, 'mywhoosh'), { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'mywhoosh', 'session.json'),
      JSON.stringify({ access_token: 'stale' }),
    )
    const { service, logger } = await makeService({ saved: CREDS })
    expect(service.connections().mywhoosh.connected).toBe(true)
    const items = await service.refresh('mywhoosh')
    expect(items).toHaveLength(1)
    expect(logger.entries().some(e => /expired/.test(e.message))).toBe(true)
  })

  it('aborts when Garmin cannot be connected and honours cancellation', async () => {
    seedMyWhoosh(2)
    const { service } = await makeService({
      saved: { MYWHOOSH_EMAIL: CREDS.MYWHOOSH_EMAIL, MYWHOOSH_PASSWORD: CREDS.MYWHOOSH_PASSWORD },
    })
    await service.refresh('mywhoosh')
    await expect(service.upload('mywhoosh', ['mw-0'])).rejects.toBeInstanceOf(CancelledError)

    const withGarmin = (await makeService({ saved: CREDS })).service
    const controller = new AbortController()
    controller.abort()
    await expect(
      withGarmin.upload('mywhoosh', ['mw-0', 'mw-1'], controller.signal),
    ).rejects.toBeInstanceOf(CancelledError)
  })

  it('reports when there is nothing to upload', async () => {
    const { service, logger } = await makeService({ saved: CREDS })
    expect(await service.upload('mywhoosh', ['unknown'])).toEqual({
      uploaded: 0,
      skipped: 1,
      failed: 0,
    })
    expect(logger.entries().at(-1)!.message).toMatch(/Nothing to upload/)
  })

  it('stops the batch when the Garmin session is revoked mid-way', async () => {
    seedMyWhoosh(1)
    const { service } = await makeService({ saved: CREDS })
    await service.refresh('mywhoosh')
    await service.connectGarmin()
    server.state.garmin.accessTokens.clear()
    server.state.garmin.revoked = true
    await expect(service.upload('mywhoosh', ['mw-0'])).rejects.toBeInstanceOf(AuthRequiredError)
  })
})

describe('concurrent sources', () => {
  it('uploads from both sources at once with a single Garmin sign-in', async () => {
    seedMyWhoosh(2)
    server.state.strava.activities.push({
      id: 300,
      name: 'Row',
      start_time: '2026-03-14T19:45:10+0000',
    })
    server.state.strava.originals['300'] = {
      fileName: '300.tcx',
      data: fixture('tcx', 'rowing-indoor.tcx'),
    }
    const { service, ui } = await makeService({
      saved: { MYWHOOSH_EMAIL: CREDS.MYWHOOSH_EMAIL, MYWHOOSH_PASSWORD: CREDS.MYWHOOSH_PASSWORD },
      browser: fakeBrowser(server),
    })
    await service.refresh('mywhoosh')
    await service.refresh('strava')
    // Garmin is not connected: both uploads need it at the same moment
    ui.answers = ['athlete@example.com', 'garmin-pass']
    const [mw, st] = await Promise.all([
      service.upload('mywhoosh', ['mw-0', 'mw-1']),
      service.upload('strava', ['300']),
    ])
    expect(mw).toEqual({ uploaded: 2, skipped: 0, failed: 0 })
    expect(st).toEqual({ uploaded: 1, skipped: 0, failed: 0 })
    expect(ui.prompts.map(p => p.kind)).toEqual(['text', 'password'])
    expect(server.state.garmin.uploads).toHaveLength(3)
  })
})

describe('Strava sync', () => {
  function seedStrava() {
    server.state.strava.activities.push(
      { id: 300, name: 'Row C', start_time: '2026-03-14T19:45:10+0000', sport_type: 'Rowing' },
      { id: 200, name: 'Row B', start_time: '2026-03-10T19:45:10+0000', sport_type: 'Rowing' },
      { id: 100, name: 'Route', start_time: '2026-03-01T19:45:10+0000', sport_type: 'Rowing' },
    )
    server.state.strava.originals['300'] = {
      fileName: '300.tcx',
      data: fixture('tcx', 'rowing-indoor.tcx'),
    }
    server.state.strava.originals['200'] = {
      fileName: 'b.fit',
      data: fixture('fit', 'run-outdoor.golden.fit'),
    }
    server.state.strava.originals['100'] = { fileName: 'c.gpx', data: Buffer.from('<gpx/>') }
  }

  it('lists, converts, caches and uploads', async () => {
    seedStrava()
    const browser = fakeBrowser(server)
    const { service } = await makeService({ saved: CREDS, browser })
    const items = await service.refresh('strava')
    expect(items.map(i => [i.id, i.name, i.sport])).toEqual([
      ['300', 'Row C', 'Rowing'],
      ['200', 'Row B', 'Rowing'],
      ['100', 'Route', 'Rowing'],
    ])

    const summary = await service.upload('strava', ['300', '200', '100'])
    expect(summary).toEqual({ uploaded: 2, skipped: 0, failed: 1 })
    expect(browser.downloads).toEqual([]) // direct downloads worked
    expect(fs.existsSync(path.join(dir, 'strava', 'files', '300.fit'))).toBe(true)
    const statuses = Object.fromEntries(service.list('strava').map(i => [i.id, i.status]))
    expect(statuses).toEqual({ '300': 'uploaded', '200': 'uploaded', '100': 'export-failed' })

    // converted with the activity's sport (rowing → fitness_equipment/indoor_rowing)
    const fit = decodeFit(server.state.garmin.uploads[0]!.data)
    const session = fit.messages.find(m => m.global === MESG.session)!
    expect([getNumber(session, 5), getNumber(session, 6)]).toEqual([4, 14])

    // incremental refresh stops at known activities
    server.state.strava.activities.unshift({ id: 400, name: 'Row D', sport_type: 'Rowing' })
    const before = server.state.requests.length
    await service.refresh('strava')
    expect(service.list('strava').map(i => i.id)).toContain('400')
    expect(
      server.state.requests.slice(before).filter(r => r.includes('training_activities')),
    ).toHaveLength(1)

    // reset removes the cached FIT
    service.reset('strava', ['300'])
    expect(fs.existsSync(path.join(dir, 'strava', 'files', '300.fit'))).toBe(false)
  })

  it('falls back to the browser when direct downloads are refused', async () => {
    seedStrava()
    server.state.strava.blockFetchDownloads = true
    const browser = fakeBrowser(server)
    const { service } = await makeService({ saved: CREDS, browser })
    await service.refresh('strava')
    expect((await service.upload('strava', ['300'])).uploaded).toBe(1)
    expect(browser.downloads).toEqual([`${server.url}/strava/activities/300/export_original`])
  })

  it('can always use browser downloads', async () => {
    seedStrava()
    const browser = fakeBrowser(server)
    const { service } = await makeService({ saved: CREDS, browser, browserDownloads: true })
    await service.refresh('strava')
    await service.upload('strava', ['200'])
    expect(browser.downloads).toHaveLength(1)
  })

  it('reconnects when the Strava session expired during refresh', async () => {
    seedStrava()
    fs.mkdirSync(path.join(dir, 'strava'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'strava', 'cookie.txt'), '_strava4_session=expired')
    const { service, logger } = await makeService({ saved: CREDS, browser: fakeBrowser(server) })
    expect(await service.refresh('strava')).toHaveLength(3)
    expect(logger.entries().some(e => /expired/.test(e.message))).toBe(true)
  })
})

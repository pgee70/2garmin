import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SettingsStore } from '../../../src/core/config/settings'
import { errorMessage, MemoryLogger, silentLogger } from '../../../src/core/log'
import { legacyLocations, migrateLegacy, parseExportedName } from '../../../src/core/migrate'
import { dataPaths, SourceStore } from '../../../src/core/sync/store'
import {
  randomBetween,
  readJson,
  sanitizeFileName,
  snippet,
  writeJson,
} from '../../../src/core/util'
import { fixture, tempDir } from '../../helpers/fixtures'

let root: string
beforeEach(() => {
  root = tempDir()
})
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
})

function write(file: string, content: string | Buffer) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, content)
}

describe('SourceStore', () => {
  it('upserts, sorts newest first and keeps real metadata over placeholders', () => {
    const store = new SourceStore('strava', path.join(root, 'strava'))
    store.upsert([
      { id: '1', name: 'Old', startTime: '2026-01-01T00:00:00.000Z' },
      { id: '2', name: 'New', startTime: '2026-02-01T00:00:00.000Z' },
      { id: '10', name: 'Activity 10', startTime: null, placeholder: true },
      { id: '9', name: 'Activity 9', startTime: null, placeholder: true },
    ])
    expect(store.activities().map(a => a.id)).toEqual(['2', '1', '10', '9'])
    store.upsert([{ id: '2', name: 'ignored', startTime: null, placeholder: true }])
    expect(store.get('2')!.name).toBe('New')
    store.upsert([{ id: '10', name: 'Real', startTime: '2026-03-01T00:00:00.000Z' }])
    expect(store.get('10')).toEqual({
      id: '10',
      name: 'Real',
      startTime: '2026-03-01T00:00:00.000Z',
    })
    // persisted
    const again = new SourceStore('strava', path.join(root, 'strava'))
    expect(again.activities()).toHaveLength(4)
  })

  it('tracks ledger entries and builds UI items', () => {
    const store = new SourceStore('mywhoosh', path.join(root, 'mw'))
    store.upsert([
      {
        id: 'a',
        name: 'Ride',
        startTime: null,
        distanceMeters: 1,
        durationSeconds: 2,
        avgPower: 3,
        avgHeartRate: 4,
        sport: 'x',
      },
    ])
    expect(store.items()[0]).toEqual({
      source: 'mywhoosh',
      id: 'a',
      name: 'Ride',
      startTime: null,
      status: 'new',
      distanceMeters: 1,
      durationSeconds: 2,
      avgPower: 3,
      avgHeartRate: 4,
      sport: 'x',
    })
    store.setEntry('a', { status: 'failed', at: 'now', detail: 'boom' })
    expect(store.items()[0]).toMatchObject({
      status: 'failed',
      statusDetail: 'boom',
      syncedAt: 'now',
    })
    expect(
      store.setEntries({ a: { status: 'uploaded', at: 'x' }, b: { status: 'uploaded', at: 'y' } }),
    ).toBe(1)
    expect(store.setEntries({ a: { status: 'uploaded', at: 'x' } }, true)).toBe(1)
    store.clearEntries(['a'])
    expect(store.entry('a')).toBeUndefined()
    store.reset()
    expect(store.activities()).toEqual([])
  })

  it('computes data paths', () => {
    const p = dataPaths('/d')
    expect(p.source('strava')).toBe(path.join('/d', 'strava'))
    expect(p.stravaFiles).toBe(path.join('/d', 'strava', 'files'))
  })
})

describe('migrateLegacy', () => {
  function seedLegacy() {
    const mw = path.join(root, 'legacy', '.mywhoosh2garmin')
    write(
      path.join(mw, 'config.json'),
      JSON.stringify({ mywhoosh_email: 'rider@x.com', garmin_email: 'g@x.com' }),
    )
    write(
      path.join(mw, 'mywhoosh_token.json'),
      JSON.stringify({ access_token: 'tok', whoosh_id: 'w' }),
    )
    write(
      path.join(mw, 'synced.json'),
      JSON.stringify({ a1: '2026-08-28T13:49:39+10:00', a2: '2026-08-28T13:49:27+10:00' }),
    )
    write(
      path.join(mw, 'oauth1_token.json'),
      JSON.stringify({ oauth_token: 'old', oauth_token_secret: 's' }),
    )
    write(path.join(mw, 'oauth2_token.json'), JSON.stringify({ access_token: 'old2' }))
    fs.utimesSync(
      path.join(mw, 'oauth1_token.json'),
      new Date('2026-01-01'),
      new Date('2026-01-01'),
    )

    const sd = path.join(root, 'legacy', 'strava-data')
    write(path.join(sd, 'cookie.txt'), '_strava4_session=abc')
    write(path.join(sd, 'ids.txt'), JSON.stringify(['300', '200', '100', '50']))
    write(path.join(sd, 'bad-ids.txt'), JSON.stringify(['50']))
    write(
      path.join(sd, 'garmin-uploaded.txt'),
      JSON.stringify(['Morning Row-300.fit', 'not-matching.txt']),
    )
    write(path.join(sd, 'files', 'Morning Row-300.fit'), fixture('fit', 'rowing-indoor.golden.fit'))
    write(path.join(sd, 'files', '200-200.fit'), fixture('fit', 'run-outdoor.golden.fit'))
    write(path.join(sd, 'files', 'junk.fit'), 'x')
    write(
      path.join(sd, 'garmin', 'oauth1_token.json'),
      JSON.stringify({ oauth_token: 'new', oauth_token_secret: 's' }),
    )
    write(path.join(sd, 'garmin', 'oauth2_token.json'), JSON.stringify({ access_token: 'new2' }))
    return { mw, sd }
  }

  it('imports both previous apps without overwriting', () => {
    const { mw, sd } = seedLegacy()
    const dataDir = path.join(root, 'data')
    const settings = new SettingsStore({ file: path.join(dataDir, 'settings.json') })
    const summary = migrateLegacy({
      dataDir,
      settings,
      mywhoosh2garminDir: mw,
      stravaDataDirs: [sd, path.join(root, 'missing')],
      stravaSportType: 'Rowing',
    })
    expect(summary).toMatchObject({
      garminTokens: true,
      mywhooshSession: true,
      mywhooshSynced: 2,
      stravaCookie: true,
      stravaActivities: 4,
      stravaUploaded: 1,
      stravaFailed: 1,
      stravaFiles: 2,
    })
    // newest Garmin tokens win
    expect(
      readJson<{ oauth_token: string }>(path.join(dataDir, 'garmin', 'oauth1_token.json'), {
        oauth_token: '',
      }).oauth_token,
    ).toBe('new')
    expect(settings.get('MYWHOOSH_EMAIL')).toBe('rider@x.com')
    expect(settings.get('GARMIN_EMAIL')).toBe('g@x.com')

    const strava = new SourceStore('strava', path.join(dataDir, 'strava'))
    expect(strava.get('300')).toMatchObject({
      name: 'Morning Row',
      startTime: '2026-03-14T19:45:10.000Z',
      sport: 'Rowing',
    })
    expect(strava.get('200')!.name).toBe('Activity 200')
    expect(strava.entry('300')!.status).toBe('uploaded')
    expect(strava.entry('50')!.status).toBe('export-failed')
    expect(fs.existsSync(path.join(dataDir, 'strava', 'files', '300.fit'))).toBe(true)
    expect(new SourceStore('mywhoosh', path.join(dataDir, 'mywhoosh')).entry('a1')!.status).toBe(
      'uploaded',
    )

    // second run: nothing new
    const again = migrateLegacy({ dataDir, settings, mywhoosh2garminDir: mw, stravaDataDirs: [sd] })
    expect(again).toMatchObject({
      garminTokens: false,
      mywhooshSession: false,
      mywhooshSynced: 0,
      stravaCookie: false,
      stravaActivities: 0,
      stravaFiles: 0,
    })
  })

  it('reports when nothing is found', () => {
    const settings = new SettingsStore({ file: path.join(root, 'settings.json') })
    const summary = migrateLegacy({
      dataDir: root,
      settings,
      mywhoosh2garminDir: path.join(root, 'nope'),
      stravaDataDirs: [],
    })
    expect(summary.messages).toEqual(['No data from previous apps was found.'])
  })

  it('parses exported file names and knows the legacy locations', () => {
    expect(parseExportedName('Morning Row-123.fit')).toEqual({ id: '123', name: 'Morning Row' })
    expect(parseExportedName('Row-1-2-456.FIT')).toEqual({ id: '456', name: 'Row-1-2' })
    expect(parseExportedName('123-123.fit')).toEqual({ id: '123' })
    expect(parseExportedName('nothing.fit')).toBeNull()
    expect(legacyLocations('/h', 'darwin')).toEqual({
      mywhoosh2garmin: path.join('/h', '.mywhoosh2garmin'),
      stravaExporter: path.join(
        '/h',
        'Library',
        'Application Support',
        'Strava Garmin Exporter',
        'data',
      ),
    })
    expect(legacyLocations('/h', 'win32', 'C:\\AppData').stravaExporter).toContain(
      'Strava Garmin Exporter',
    )
    expect(legacyLocations('/h', 'linux').stravaExporter).toContain('Strava Garmin Exporter')
  })
})

describe('log and util', () => {
  it('fans out log entries and bounds history', () => {
    const logger = new MemoryLogger(2)
    const seen: string[] = []
    const unsubscribe = logger.subscribe(e => seen.push(`${e.level}:${e.message}`))
    logger.info('a')
    logger.success('b')
    logger.warn('c')
    unsubscribe()
    logger.error('d')
    expect(seen).toEqual(['info:a', 'success:b', 'warn:c'])
    expect(logger.entries().map(e => e.message)).toEqual(['c', 'd'])
    silentLogger.info('ignored')
    expect(errorMessage(new Error('x'))).toBe('x')
    expect(errorMessage('y')).toBe('y')
  })

  it('has small helpers', () => {
    expect(sanitizeFileName(' a/b:c*?"<>|.\n ')).toBe('a_b_c______')
    expect(snippet('  a \n b  ')).toBe('a b')
    expect(snippet('x'.repeat(10), 5)).toBe('xxxxx…')
    expect(randomBetween(3, 3)).toBe(3)
    expect(randomBetween(1, 10, () => 0.999)).toBe(10)
    const file = path.join(root, 'deep', 'x.json')
    writeJson(file, { a: 1 })
    expect(readJson(file, null)).toEqual({ a: 1 })
    expect(readJson(path.join(root, 'none.json'), 'fallback')).toBe('fallback')
    const broken = path.join(root, 'broken.json')
    fs.writeFileSync(broken, '{not json')
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(readJson(broken, 'fb')).toBe('fb')
    expect(fs.existsSync(broken)).toBe(false)
    expect(fs.readdirSync(root).some(f => f.startsWith('broken.json.corrupt-'))).toBe(true)
  })
})

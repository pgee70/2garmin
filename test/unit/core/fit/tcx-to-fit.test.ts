import { describe, expect, it } from 'vitest'
import { decodeFit, getNumber } from '../../../../src/core/fit/codec'
import { MESG } from '../../../../src/core/fit/profile'
import { readFitStartTime } from '../../../../src/core/fit/start-time'
import { extractLaps, parseTcx } from '../../../../src/core/fit/tcx'
import { convertTcxToFit } from '../../../../src/core/fit/tcx-to-fit'
import {
  isValidTimezone,
  timezoneOffsetSeconds,
  toZonedIso,
} from '../../../../src/core/fit/timezone'
import { zonesTargetMessage } from '../../../../src/core/fit/writer'
import { fixture, fixtureText, GOLDEN_OPTIONS, TEST_PROFILE } from '../../../helpers/fixtures'

const ROWING = { fitSport: 4, fitSubSport: 14 }
const RUN = { fitSport: 1, fitSubSport: 0 }
const RIDE = { fitSport: 2, fitSubSport: 7 }

describe('convertTcxToFit — byte-identical with the original Strava exporter', () => {
  it('indoor rowing (no GPS → fallback position, integrated stroke count)', () => {
    const result = convertTcxToFit(fixtureText('tcx', 'rowing-indoor.tcx'), {
      ...GOLDEN_OPTIONS,
      sport: ROWING,
    })
    expect(result.fit.equals(fixture('fit', 'rowing-indoor.golden.fit'))).toBe(true)
    expect(result.startTime).toBe(Date.parse('2026-03-14T19:45:10Z') / 1000)
  })

  it('outdoor run (GPS with dropout, <Steps>, <Notes> name)', () => {
    const result = convertTcxToFit(fixtureText('tcx', 'run-outdoor.tcx'), {
      ...GOLDEN_OPTIONS,
      sport: RUN,
    })
    expect(result.fit.equals(fixture('fit', 'run-outdoor.golden.fit'))).toBe(true)
    expect(result.name).toBe('Evening Run')
  })
})

describe('convertTcxToFit — behaviour', () => {
  const rowing = convertTcxToFit(fixtureText('tcx', 'rowing-indoor.tcx'), {
    ...GOLDEN_OPTIONS,
    sport: ROWING,
  })
  const file = decodeFit(rowing.fit)

  it('writes a valid activity with the requested sport', () => {
    expect(file.crcValid).toBe(true)
    const sport = file.messages.find(m => m.global === MESG.sport)!
    expect(getNumber(sport, 0)).toBe(4)
    expect(getNumber(sport, 1)).toBe(14)
    const session = file.messages.find(m => m.global === MESG.session)!
    expect(getNumber(session, 5)).toBe(4)
    expect(getNumber(session, 6)).toBe(14)
    expect(readFitStartTime(rowing.fit)).toBe(rowing.startTime)
  })

  it('splits into 500 m laps', () => {
    const laps = file.messages.filter(m => m.global === MESG.lap)
    expect(laps).toHaveLength(6) // 2612 m → 6 laps
  })

  it('uses the fallback position when the activity has no GPS', () => {
    const record = file.messages.find(m => m.global === MESG.record)!
    const semicircles = (deg: number) => Math.trunc(deg * (2 ** 31 / 180))
    expect(getNumber(record, 0)).toBe(semicircles(GOLDEN_OPTIONS.fallbackLatitude))
    expect(getNumber(record, 1)).toBe(semicircles(GOLDEN_OPTIONS.fallbackLongitude))
  })

  it('sets the local timestamp from the configured timezone', () => {
    const activity = file.messages.find(m => m.global === MESG.activity)!
    const ts = getNumber(activity, 253)!
    const local = getNumber(activity, 5)!
    expect(local - ts).toBe(3600) // Berlin is UTC+1 in mid-March (before DST)
  })

  it('converts every trackpoint of multi-lap files', () => {
    const ride = convertTcxToFit(fixtureText('tcx', 'ride-multilap.tcx'), {
      ...GOLDEN_OPTIONS,
      sport: RIDE,
    })
    const records = decodeFit(ride.fit).messages.filter(m => m.global === MESG.record)
    expect(records).toHaveLength(120)
  })

  it('falls back to a single lap when there is no distance data', () => {
    const xml = fixtureText('tcx', 'ride-multilap.tcx').replace(
      /<DistanceMeters>[^<]*<\/DistanceMeters>/g,
      '',
    )
    const ride = convertTcxToFit(xml, { ...GOLDEN_OPTIONS, sport: RIDE })
    const msgs = decodeFit(ride.fit).messages
    expect(msgs.filter(m => m.global === MESG.lap)).toHaveLength(1)
    expect(msgs.filter(m => m.global === MESG.record)).toHaveLength(120)
  })

  it('rejects non-TCX input and empty activities', () => {
    const opts = { ...GOLDEN_OPTIONS, sport: ROWING }
    expect(() => convertTcxToFit('<gpx></gpx>', opts)).toThrow(/not a TrainingCenterDatabase/)
    expect(() =>
      convertTcxToFit('<TrainingCenterDatabase><Activities/></TrainingCenterDatabase>', opts),
    ).toThrow(/no Activity/)
    expect(() =>
      convertTcxToFit(
        '<TrainingCenterDatabase><Activities><Activity><Lap><DistanceMeters>0</DistanceMeters></Lap></Activity></Activities></TrainingCenterDatabase>',
        opts,
      ),
    ).toThrow(/no trackpoints/)
  })

  it('rejects trackpoints with invalid times', () => {
    const xml = fixtureText('tcx', 'ride-multilap.tcx').replace(
      '<Time>2026-05-20T06:00:00Z</Time>',
      '<Time>not-a-date</Time>',
    )
    expect(() => convertTcxToFit(xml, { ...GOLDEN_OPTIONS, sport: RIDE })).toThrow(/invalid time/)
  })
})

describe('parseTcx / extractLaps', () => {
  it('reads <Steps> when present and integrates cadence otherwise', () => {
    const run = parseTcx(fixtureText('tcx', 'run-outdoor.tcx'), 'UTC')
    expect(run.totalStrokes).toBe(1500)
    const row = parseTcx(fixtureText('tcx', 'rowing-indoor.tcx'), 'UTC')
    expect(row.totalStrokes).toBeGreaterThan(200)
    expect(row.totalDistanceMeters).toBe(2612)
  })

  it('computes lap KPIs', () => {
    const parsed = parseTcx(fixtureText('tcx', 'ride-multilap.tcx'), 'UTC')
    const { laps } = extractLaps(parsed, TEST_PROFILE, 1000)
    expect(laps.length).toBe(3) // 3 × 1000 m laps
    expect(laps[0]!.avgWatts).toBe(200)
    expect(laps[0]!.averageHeartRateBpm).toBe(140)
    expect(laps[0]!.calories).toBeGreaterThan(0)
  })
})

describe('timezone helpers', () => {
  it('computes offsets including DST and half-hour zones', () => {
    expect(timezoneOffsetSeconds(new Date('2026-01-15T00:00:00Z'), 'Europe/Berlin')).toBe(1 * 3600)
    expect(timezoneOffsetSeconds(new Date('2026-07-15T00:00:00Z'), 'Europe/Berlin')).toBe(2 * 3600)
    expect(timezoneOffsetSeconds(new Date('2026-07-15T00:00:00Z'), 'Asia/Kolkata')).toBe(5.5 * 3600)
    expect(timezoneOffsetSeconds(new Date('2026-07-15T00:00:00Z'), 'America/New_York')).toBe(
      -4 * 3600,
    )
    expect(timezoneOffsetSeconds(new Date('2026-07-15T00:00:00Z'), 'UTC')).toBe(0)
  })

  it('formats zoned ISO strings', () => {
    expect(toZonedIso('2026-01-15T00:00:00Z', 'Europe/Berlin')).toBe('2026-01-15T01:00:00+01:00')
    expect(toZonedIso('2026-07-15T12:00:00Z', 'America/New_York')).toBe('2026-07-15T08:00:00-04:00')
  })

  it('validates timezones', () => {
    expect(isValidTimezone('Europe/Berlin')).toBe(true)
    expect(isValidTimezone('Mars/Olympus')).toBe(false)
  })
})

describe('writer', () => {
  it('validates the age for the zones target message', () => {
    expect(() => zonesTargetMessage(3)).toThrow(/out of range/)
    expect(() => zonesTargetMessage(120)).toThrow(/out of range/)
    expect(zonesTargetMessage(40).length).toBeGreaterThan(0)
  })
})

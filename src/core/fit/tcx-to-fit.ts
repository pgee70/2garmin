// TCX → FIT conversion. Ported from strava-activities-bulk-exporter-for-garmin-connect
// (Library/Fit/TcxToFit.ts; originally Coxswain2Fit's FITpreparator.py).
// The resulting activity carries the requested FIT sport/sub_sport, so Garmin
// Connect imports it as that sport instead of "Other".

import { extractLaps, parseTcx, type AthleteProfile, type RawRecord, type LapKpi } from './tcx'
import { timezoneOffsetSeconds } from './timezone'
import {
  activityMessage,
  eventMessage,
  fileIdMessage,
  finishFit,
  fitMainHeader,
  FIT_EPOCH_OFFSET,
  lapMessage,
  recordMessage,
  sessionMessage,
  sportMessage,
  userProfileMessage,
  zonesTargetMessage,
  type FitLap,
  type FitRecord,
  type FitSession,
} from './writer'

export interface FitSport {
  fitSport: number
  fitSubSport: number
}

export interface TcxConversionOptions {
  sport: FitSport
  /** IANA timezone used for the activity's local timestamp. */
  timeZone: string
  profile: AthleteProfile
  /** Fallback position (decimal degrees) for activities without any GPS data. */
  fallbackLatitude: number
  fallbackLongitude: number
}

export interface TcxConversion {
  fit: Buffer
  /** Start time as Unix epoch seconds. */
  startTime: number
  name?: string
}

const trunc = Math.trunc

function epochCalcSec(iso: string): number {
  return trunc(new Date(iso).getTime() / 1000) - FIT_EPOCH_OFFSET
}

function degreeToSemicircle(degree: number): number {
  return trunc(degree * (2 ** 31 / 180))
}

const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length

function prepareRecords(recordLaps: RawRecord[][], opts: TcxConversionOptions): FitRecord[][] {
  // A position counts as missing when it parses to (0, 0) — the parser emits
  // '0'/'0' for absent <Position>. Missing points inherit the nearest recorded
  // position (GPS dropouts must not jump to the fallback); only activities
  // without any position use the configured fallback.
  type LatLon = { lat: number; lon: number }
  const positions: (LatLon | null)[][] = recordLaps.map(records =>
    records.map(record => {
      const lat = parseFloat(record[1])
      const lon = parseFloat(record[2])
      const missing = !Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)
      return missing ? null : { lat, lon }
    }),
  )

  let last: LatLon | null = null
  for (const lap of positions) {
    for (let i = 0; i < lap.length; i++) {
      if (lap[i]) last = lap[i]!
      else if (last) lap[i] = last
    }
  }
  let next: LatLon | null = null
  for (const lap of [...positions].reverse()) {
    for (let i = lap.length - 1; i >= 0; i--) {
      if (lap[i]) next = lap[i]!
      else if (next) lap[i] = next
    }
  }

  return recordLaps.map((records, lapIndex) =>
    records.map((record, i) => {
      const position = positions[lapIndex]![i]
      return {
        timestamp: epochCalcSec(record[0]),
        positionLat: degreeToSemicircle(position ? position.lat : opts.fallbackLatitude),
        positionLong: degreeToSemicircle(position ? position.lon : opts.fallbackLongitude),
        heartRate: Math.max(0, trunc(parseFloat(record[3]) || 0)),
        cadence: Math.max(0, trunc(parseFloat(record[4]) || 0)),
        distance: Math.max(0, trunc(parseFloat(record[5]) || 0)) * 100,
        // speeds derived from distance deltas can be negative; clamp to 0
        speed: Math.max(0, trunc((parseFloat(record[6]) || 0) * 1000)),
        power: Math.max(0, trunc(parseFloat(record[7]) || 0)),
      }
    }),
  )
}

function prepareLaps(lapTotals: LapKpi[], fitRecords: FitRecord[][]): FitLap[] {
  return lapTotals.map((lap, index) => {
    const records = fitRecords[index]!
    const first = records[0]!
    const last = records[records.length - 1]!
    const elapsed = (last.timestamp - first.timestamp) * 1000
    return {
      messageIndex: index,
      timestamp: last.timestamp,
      startTime: index === 0 ? first.timestamp : first.timestamp + 1,
      startPositionLat: first.positionLat,
      startPositionLong: first.positionLong,
      endPositionLat: last.positionLat,
      endPositionLong: last.positionLong,
      totalElapsedTime: Math.max(0, trunc(elapsed)),
      totalTimerTime: Math.max(0, trunc(elapsed)),
      totalDistance: Math.max(0, trunc(lap.distanceMeters * 100)),
      totalCalories: Math.max(0, trunc(lap.calories)),
      avgSpeed: Math.max(0, trunc(lap.avgSpeed * 1000)),
      maxSpeed: Math.max(0, trunc(lap.maximumSpeed * 1000)),
      avgHeartRate: Math.max(0, trunc(lap.averageHeartRateBpm)),
      maxHeartRate: Math.max(0, trunc(lap.maximumHeartRateBpm)),
      avgCadence: Math.max(0, trunc(lap.meanCadence)),
      maxCadence: Math.max(0, trunc(lap.maxCadence)),
      avgPower: Math.max(0, trunc(lap.avgWatts)),
      maxPower: Math.max(0, trunc(lap.maxWatts)),
    }
  })
}

function prepareSession(
  fitLaps: FitLap[],
  flat: FitRecord[],
  totalStrokes: number,
  sport: FitSport,
): FitSession {
  const first = flat[0]!
  const last = flat[flat.length - 1]!
  const durationSeconds = last.timestamp - first.timestamp
  const avgPower = trunc(mean(flat.map(r => r.power)))
  return {
    timestamp: last.timestamp + 1,
    startTime: first.timestamp,
    startPositionLat: first.positionLat,
    startPositionLong: first.positionLong,
    sport: sport.fitSport,
    subSport: sport.fitSubSport,
    totalElapsedTime: trunc(durationSeconds * 1000),
    totalTimerTime: trunc(durationSeconds * 1000),
    totalDistance: trunc(last.distance - first.distance),
    totalCalories: trunc(fitLaps.reduce((sum, l) => sum + l.totalCalories, 0)),
    avgSpeed: trunc(mean(flat.map(r => r.speed))),
    maxSpeed: trunc(Math.max(...flat.map(r => r.speed))),
    avgHeartRate: trunc(mean(flat.map(r => r.heartRate))),
    maxHeartRate: trunc(Math.max(...flat.map(r => r.heartRate))),
    avgCadence: trunc(mean(flat.map(r => r.cadence))),
    maxCadence: trunc(Math.max(...flat.map(r => r.cadence))),
    avgPower,
    maxPower: trunc(Math.max(...flat.map(r => r.power))),
    numLaps: fitLaps.length,
    totalWork: trunc(avgPower * durationSeconds),
    minHeartRate: 60,
    strokeCount: trunc(totalStrokes),
  }
}

export function convertTcxToFit(xml: string, opts: TcxConversionOptions): TcxConversion {
  const parsed = parseTcx(xml, opts.timeZone)
  if (parsed.trackpoints.length === 0) throw new Error('TCX file contains no trackpoints')

  const { laps, records } = extractLaps(parsed, opts.profile)
  const fitRecords = prepareRecords(records, opts)
  const fitLaps = prepareLaps(laps, fitRecords)
  const flat = fitRecords.flat()
  const startTimestamp = flat[0]!.timestamp
  const endTimestamp = flat[flat.length - 1]!.timestamp

  // Garmin Connect uses the activity's local_timestamp to place it in the
  // athlete's timezone; use the configured timezone, not the machine's.
  const endLocalTimestamp =
    endTimestamp +
    timezoneOffsetSeconds(new Date((endTimestamp + FIT_EPOCH_OFFSET) * 1000), opts.timeZone)

  const session = prepareSession(fitLaps, flat, parsed.totalStrokes, opts.sport)

  const parts: Buffer[] = [fitMainHeader()]
  parts.push(fileIdMessage(startTimestamp))
  parts.push(eventMessage(startTimestamp, 0, 0, 1)) // timer start (manual)
  parts.push(userProfileMessage())
  parts.push(zonesTargetMessage(opts.profile.age))
  parts.push(sportMessage(opts.sport.fitSport, opts.sport.fitSubSport))
  fitLaps.forEach((lap, index) => {
    for (const record of fitRecords[index]!) parts.push(recordMessage(record))
    parts.push(lapMessage(lap))
  })
  parts.push(eventMessage(endTimestamp, 0, 4, 0)) // timer stop
  parts.push(sessionMessage(session))
  parts.push(
    activityMessage(
      endTimestamp + 1,
      endLocalTimestamp + 1,
      (endTimestamp - startTimestamp) * 100,
      1,
    ),
  )

  const result: TcxConversion = {
    fit: finishFit(Buffer.concat(parts)),
    startTime: startTimestamp + FIT_EPOCH_OFFSET,
  }
  if (parsed.name) result.name = parsed.name
  return result
}

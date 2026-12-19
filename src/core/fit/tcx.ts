// TCX parsing and lap/record extraction. Ported from
// strava-activities-bulk-exporter-for-garmin-connect (Library/Fit/TcxParser.ts),
// itself a port of Coxswain2Fit/TCXextractor.py. Configuration that used to be
// read from process.env at import time is now passed in explicitly.

import { XMLParser } from 'fast-xml-parser'
import { toZonedIso } from './timezone'

export interface AthleteProfile {
  age: number
  weightKg: number
  vo2max: number
}

export const DEFAULT_LAP_DISTANCE_METERS = 500

/** [time, lat, lon, heartRate, cadence, distanceMeters, speed, watts] as strings */
export type RawRecord = [string, string, string, string, string, string, string, string]

export interface LapKpi {
  startTime: string
  totalTimeSeconds: number
  distanceMeters: number
  maximumSpeed: number
  calories: number
  averageHeartRateBpm: number
  maximumHeartRateBpm: number
  avgSpeed: number
  maxCadence: number
  meanCadence: number
  avgWatts: number
  maxWatts: number
}

export interface RawTrackpoint {
  time: string
  lat: string
  lon: string
  heartRate: string
  cadence: string
  distance: string
  watts: string
}

export interface ParsedTcx {
  trackpoints: RawTrackpoint[]
  totalDistanceMeters: number
  totalStrokes: number
  /** Activity name from <Notes>, when present. */
  name?: string
}

type XmlNode = Record<string, unknown>

const localName = (key: string) => (key.includes(':') ? key.split(':').pop()! : key)

function childByLocalName(node: unknown, name: string): unknown {
  if (!node || typeof node !== 'object') return undefined
  for (const key of Object.keys(node)) {
    if (localName(key) === name) return (node as XmlNode)[key]
  }
  return undefined
}

function asArray(value: unknown): unknown[] {
  if (value === undefined || value === null) return []
  return Array.isArray(value) ? value : [value]
}

function textOf(value: unknown, fallback: string): string {
  if (value === undefined || value === null) return fallback
  const text = typeof value === 'object' ? (value as XmlNode)['#text'] : value
  if (text === undefined || text === null) return fallback
  return String(text).trim()
}

function findByLocalName(node: unknown, name: string): string | null {
  if (!node || typeof node !== 'object') return null
  const obj = node as XmlNode
  for (const key of Object.keys(obj)) {
    if (localName(key) === name && typeof obj[key] !== 'object') return String(obj[key]).trim()
  }
  for (const key of Object.keys(obj)) {
    const value = obj[key]
    if (value && typeof value === 'object') {
      for (const item of Array.isArray(value) ? value : [value]) {
        const found = findByLocalName(item, name)
        if (found !== null) return found
      }
    }
  }
  return null
}

export function parseTcx(xml: string, timeZone: string): ParsedTcx {
  const parser = new XMLParser({ ignoreAttributes: false, parseTagValue: false, trimValues: true })
  const root: unknown = parser.parse(xml)

  const database = childByLocalName(root, 'TrainingCenterDatabase')
  if (!database) throw new Error('not a TrainingCenterDatabase (TCX) file')
  const activity = asArray(
    childByLocalName(childByLocalName(database, 'Activities'), 'Activity'),
  )[0]
  if (!activity) throw new Error('TCX file contains no Activity')

  // the summed lap distance drives the lap splitting. (The original used only
  // the first <Lap>, which silently dropped trackpoints of multi-lap files;
  // single-lap files — the common case — convert identically.)
  const laps = asArray(childByLocalName(activity, 'Lap'))
  const totalDistanceMeters = Math.trunc(
    laps.reduce<number>(
      (sum, lap) => sum + (parseFloat(textOf(childByLocalName(lap, 'DistanceMeters'), '0')) || 0),
      0,
    ),
  )

  const trackpoints: RawTrackpoint[] = []
  for (const lap of laps) {
    for (const track of asArray(childByLocalName(lap, 'Track'))) {
      for (const tp of asArray(childByLocalName(track, 'Trackpoint'))) {
        const tpx = childByLocalName(childByLocalName(tp, 'Extensions'), 'TPX')
        const time = textOf(childByLocalName(tp, 'Time'), '')
        if (!time || Number.isNaN(Date.parse(time))) {
          throw new Error(`TCX trackpoint has an invalid time: "${time}"`)
        }
        const position = childByLocalName(tp, 'Position')
        trackpoints.push({
          time: toZonedIso(time, timeZone),
          lat: textOf(childByLocalName(position, 'LatitudeDegrees'), '0'),
          lon: textOf(childByLocalName(position, 'LongitudeDegrees'), '0'),
          heartRate: textOf(childByLocalName(childByLocalName(tp, 'HeartRateBpm'), 'Value'), '0'),
          cadence: textOf(childByLocalName(tpx, 'RunCadence'), '0'),
          distance: textOf(childByLocalName(tp, 'DistanceMeters'), '0'),
          watts: textOf(childByLocalName(tpx, 'Watts'), '0'),
        })
      }
    }
  }

  // total strokes: <Steps> element if present, else integrate cadence
  let totalStrokes = 0
  const steps = findByLocalName(root, 'Steps')
  if (steps !== null) {
    totalStrokes = Math.trunc(parseFloat(steps) || 0)
  } else if (trackpoints.length >= 2) {
    let strokeCount = 0
    for (let i = 1; i < trackpoints.length; i++) {
      const deltaSeconds =
        (new Date(trackpoints[i]!.time).getTime() - new Date(trackpoints[i - 1]!.time).getTime()) /
        1000
      if (deltaSeconds <= 0) continue
      const cadenceSpm = parseFloat(trackpoints[i]!.cadence)
      if (isNaN(cadenceSpm)) continue
      strokeCount += cadenceSpm * (deltaSeconds / 60)
    }
    totalStrokes = Math.round(strokeCount)
  }

  const notes = textOf(childByLocalName(activity, 'Notes'), '')
  const parsed: ParsedTcx = { trackpoints, totalDistanceMeters, totalStrokes }
  if (notes) parsed.name = notes
  return parsed
}

const mean = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length

function buildLap(trackpoints: RawTrackpoint[], profile: AthleteProfile) {
  const records: RawRecord[] = trackpoints.map((tp, x) => {
    // most TCX exports have no speed; derive it from the distance delta
    let speed = '0'
    if (x > 0) {
      const prev = trackpoints[x - 1]!
      const deltaSeconds = (new Date(tp.time).getTime() - new Date(prev.time).getTime()) / 1000
      if (deltaSeconds > 0) {
        speed = String((parseFloat(tp.distance) - parseFloat(prev.distance)) / deltaSeconds)
      }
    }
    return [tp.time, tp.lat, tp.lon, tp.heartRate, tp.cadence, tp.distance, speed, tp.watts]
  })

  // calories burned per trackpoint (same formula as the Python original)
  let calories = 0
  for (const tp of trackpoints) {
    const hr = parseFloat(tp.heartRate) || 0
    calories +=
      ((-95.7735 +
        0.271 * profile.age +
        0.394 * profile.weightKg +
        0.404 * profile.vo2max +
        0.634 * hr) *
        (1 / 60)) /
      4.184
  }

  const numeric = trackpoints.map((tp, i) => ({
    hr: parseFloat(tp.heartRate) || 0,
    cadence: parseFloat(tp.cadence) || 0,
    distance: parseFloat(tp.distance) || 0,
    speed: parseFloat(records[i]![6]) || 0,
    watts: parseFloat(tp.watts) || 0,
  }))

  const startMs = new Date(trackpoints[0]!.time).getTime()
  const endMs = new Date(trackpoints[trackpoints.length - 1]!.time).getTime()

  const kpi: LapKpi = {
    startTime: trackpoints[0]!.time,
    totalTimeSeconds: (endMs - startMs) / 1000,
    distanceMeters: numeric[numeric.length - 1]!.distance - numeric[0]!.distance,
    maximumSpeed: Math.max(...numeric.map(n => n.speed)),
    calories,
    averageHeartRateBpm: mean(numeric.map(n => n.hr)),
    maximumHeartRateBpm: Math.max(...numeric.map(n => n.hr)),
    avgSpeed: mean(numeric.map(n => n.speed)),
    maxCadence: Math.max(...numeric.map(n => n.cadence)),
    meanCadence: mean(numeric.map(n => n.cadence)),
    avgWatts: mean(numeric.map(n => n.watts)),
    maxWatts: Math.max(...numeric.map(n => n.watts)),
  }
  return { kpi, records }
}

/** Splits trackpoints into fixed-distance laps (500 m by default). */
export function extractLaps(
  parsed: ParsedTcx,
  profile: AthleteProfile,
  lapDistance = DEFAULT_LAP_DISTANCE_METERS,
): { laps: LapKpi[]; records: RawRecord[][] } {
  const { trackpoints, totalDistanceMeters } = parsed
  const lapCount =
    totalDistanceMeters % lapDistance === 0
      ? totalDistanceMeters / lapDistance
      : Math.floor(totalDistanceMeters / lapDistance) + 1

  const laps: LapKpi[] = []
  const records: RawRecord[][] = []
  for (let x = 0; x < lapCount; x++) {
    const lower = lapDistance * x
    const upper = lapDistance * (x + 1)
    const bucket = trackpoints.filter(tp => {
      const d = parseFloat(tp.distance) || 0
      return d >= lower && d < upper
    })
    if (bucket.length === 0) continue
    const lap = buildLap(bucket, profile)
    laps.push(lap.kpi)
    records.push(lap.records)
  }
  if (laps.length === 0 && trackpoints.length > 0) {
    // no usable distance data (e.g. a stationary workout): a single lap
    const lap = buildLap(trackpoints, profile)
    laps.push(lap.kpi)
    records.push(lap.records)
  }
  return { laps, records }
}

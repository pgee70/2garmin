// Minimal FIT activity writer used by the TCX → FIT converter. Ported from
// strava-activities-bulk-exporter-for-garmin-connect (Library/Fit/FitWriter.ts),
// itself a port of Coxswain2Fit/ToFit.py. Output is kept byte-identical to the
// original so files that Garmin already accepts keep being accepted.

import { fitCrc } from './crc'

export { FIT_EPOCH_OFFSET } from './profile'

export type WriterBaseType =
  | 'enum'
  | 'sint8'
  | 'uint8'
  | 'sint16'
  | 'uint16'
  | 'sint32'
  | 'uint32'
  | 'uint8z'
  | 'uint16z'
  | 'uint32z'

/** [field definition number, base type, value] */
export type WriterField = [number, WriterBaseType, number]

const BASE_TYPES: Record<WriterBaseType, [number, number]> = {
  enum: [0x00, 1],
  sint8: [0x01, 1],
  uint8: [0x02, 1],
  sint16: [0x83, 2],
  uint16: [0x84, 2],
  sint32: [0x85, 4],
  uint32: [0x86, 4],
  uint8z: [0x0a, 1],
  uint16z: [0x8b, 2],
  uint32z: [0x8c, 4],
}

function packValue(type: WriterBaseType, value: number): Buffer {
  const [, size] = BASE_TYPES[type]
  const buf = Buffer.alloc(size)
  switch (type) {
    case 'enum':
    case 'uint8':
    case 'uint8z':
      buf.writeUInt8(value, 0)
      break
    case 'sint8':
      buf.writeInt8(value, 0)
      break
    case 'uint16':
    case 'uint16z':
      buf.writeUInt16LE(value, 0)
      break
    case 'sint16':
      buf.writeInt16LE(value, 0)
      break
    case 'uint32':
    case 'uint32z':
      buf.writeUInt32LE(value >>> 0, 0)
      break
    case 'sint32':
      buf.writeInt32LE(value | 0, 0)
      break
  }
  return buf
}

/** A definition message followed by its data message (little endian). */
export function buildMessage(global: number, fields: WriterField[], localType = 0): Buffer {
  const def = Buffer.alloc(6)
  def.writeUInt8((localType & 0x0f) | 0x40, 0)
  def.writeUInt8(0, 1)
  def.writeUInt8(0, 2)
  def.writeUInt16LE(global, 3)
  def.writeUInt8(fields.length, 5)
  const defParts: Buffer[] = [def]
  const dataParts: Buffer[] = [Buffer.from([localType & 0x0f])]
  for (const [num, type, value] of fields) {
    const [baseType, size] = BASE_TYPES[type]
    defParts.push(Buffer.from([num, size, baseType]))
    dataParts.push(packValue(type, value))
  }
  return Buffer.concat([...defParts, ...dataParts])
}

/** 14-byte FIT header; data size is patched by finishFit (header CRC 0 = not computed). */
export function fitMainHeader(): Buffer {
  const header = Buffer.alloc(14)
  header.writeUInt8(14, 0)
  header.writeUInt8(0x20, 1)
  header.writeUInt16LE(2140, 2)
  header.write('.FIT', 8, 'ascii')
  return header
}

/** Patches the data size into the header and appends the file CRC. */
export function finishFit(file: Buffer): Buffer {
  file.writeUInt32LE(file.length - 14, 4)
  const crc = Buffer.alloc(2)
  crc.writeUInt16LE(fitCrc(file), 0)
  return Buffer.concat([file, crc])
}

// manufacturer 118 = Waterrower, product 1 = S4 (as in the Python original)
export function fileIdMessage(
  timeCreated: number,
  type = 4,
  manufacturer = 118,
  product = 1,
  serial = 1234567891,
): Buffer {
  return buildMessage(0, [
    [0, 'enum', type],
    [1, 'uint16', manufacturer],
    [2, 'uint16', product],
    [3, 'uint32z', serial],
    [4, 'uint32', timeCreated],
  ])
}

export function eventMessage(
  timestamp: number,
  event: number,
  eventType: number,
  timerTrigger: number,
): Buffer {
  return buildMessage(21, [
    [253, 'uint32', timestamp],
    [0, 'enum', event],
    [1, 'enum', eventType],
    [3, 'enum', timerTrigger],
  ])
}

/** gender, age, height (cm), weight (kg × 10), resting hr, max hr */
export function userProfileMessage(
  attr: [number, number, number, number, number, number] = [1, 30, 170, 700, 60, 200],
): Buffer {
  return buildMessage(3, [
    [1, 'enum', attr[0]],
    [2, 'uint8', attr[1]],
    [3, 'uint8', attr[2]],
    [4, 'uint16', attr[3]],
    [8, 'uint8', attr[4]],
    [11, 'uint8', attr[5]],
  ])
}

export function sportMessage(sport: number, subSport: number): Buffer {
  return buildMessage(12, [
    [0, 'enum', sport],
    [1, 'enum', subSport],
  ])
}

/** Max heart rate per the Mayo Clinic formula: 208 - 0.7 × age. */
export function zonesTargetMessage(age = 30): Buffer {
  if (age < 5 || age > 110) {
    throw new Error(`Age ${age} is out of range (must be between 5 and 110)`)
  }
  return buildMessage(7, [[1, 'uint8', Math.trunc(208 - 0.7 * age)]])
}

export interface FitRecord {
  timestamp: number
  positionLat: number
  positionLong: number
  heartRate: number
  cadence: number
  distance: number
  speed: number
  power: number
}

export function recordMessage(r: FitRecord): Buffer {
  return buildMessage(20, [
    [253, 'uint32', r.timestamp],
    [0, 'sint32', r.positionLat],
    [1, 'sint32', r.positionLong],
    [3, 'uint8', r.heartRate],
    [4, 'uint8', r.cadence],
    [5, 'uint32', r.distance],
    [6, 'uint16', r.speed],
    [7, 'uint16', r.power],
  ])
}

export interface FitLap {
  messageIndex: number
  timestamp: number
  startTime: number
  startPositionLat: number
  startPositionLong: number
  endPositionLat: number
  endPositionLong: number
  totalElapsedTime: number
  totalTimerTime: number
  totalDistance: number
  totalCalories: number
  avgSpeed: number
  maxSpeed: number
  avgHeartRate: number
  maxHeartRate: number
  avgCadence: number
  maxCadence: number
  avgPower: number
  maxPower: number
}

export function lapMessage(l: FitLap): Buffer {
  return buildMessage(19, [
    [253, 'uint32', l.timestamp],
    [2, 'uint32', l.startTime],
    [3, 'sint32', l.startPositionLat],
    [4, 'sint32', l.startPositionLong],
    [5, 'sint32', l.endPositionLat],
    [6, 'sint32', l.endPositionLong],
    [7, 'uint32', l.totalElapsedTime],
    [8, 'uint32', l.totalTimerTime],
    [9, 'uint32', l.totalDistance],
    [11, 'uint16', l.totalCalories],
    [13, 'uint16', l.avgSpeed],
    [14, 'uint16', l.maxSpeed],
    [15, 'uint8', l.avgHeartRate],
    [16, 'uint8', l.maxHeartRate],
    [17, 'uint8', l.avgCadence],
    [18, 'uint8', l.maxCadence],
    [19, 'uint16', l.avgPower],
    [20, 'uint16', l.maxPower],
    [254, 'uint16', l.messageIndex],
  ])
}

export interface FitSession {
  timestamp: number
  startTime: number
  startPositionLat: number
  startPositionLong: number
  sport: number
  subSport: number
  totalElapsedTime: number
  totalTimerTime: number
  totalDistance: number
  totalCalories: number
  avgSpeed: number
  maxSpeed: number
  avgHeartRate: number
  maxHeartRate: number
  avgCadence: number
  maxCadence: number
  avgPower: number
  maxPower: number
  numLaps: number
  totalWork: number
  minHeartRate: number
  strokeCount: number
}

export function sessionMessage(s: FitSession): Buffer {
  return buildMessage(18, [
    [253, 'uint32', s.timestamp],
    [2, 'uint32', s.startTime],
    [3, 'sint32', s.startPositionLat],
    [4, 'sint32', s.startPositionLong],
    [5, 'enum', s.sport],
    [6, 'enum', s.subSport],
    [7, 'uint32', s.totalElapsedTime],
    [8, 'uint32', s.totalTimerTime],
    [9, 'uint32', s.totalDistance],
    [11, 'uint16', s.totalCalories],
    [14, 'uint16', s.avgSpeed],
    [15, 'uint16', s.maxSpeed],
    [16, 'uint8', s.avgHeartRate],
    [17, 'uint8', s.maxHeartRate],
    [18, 'uint8', s.avgCadence],
    [19, 'uint8', s.maxCadence],
    [20, 'uint16', s.avgPower],
    [21, 'uint16', s.maxPower],
    [25, 'uint16', 0], // first_lap_index
    [26, 'uint16', s.numLaps],
    [48, 'uint32', s.totalWork],
    [64, 'uint8', s.minHeartRate],
    [10, 'uint32', s.strokeCount],
  ])
}

export function activityMessage(
  timestamp: number,
  localTimestamp: number,
  totalTimerTime: number,
  numSessions = 1,
): Buffer {
  return buildMessage(34, [
    [253, 'uint32', timestamp],
    [5, 'uint32', localTimestamp],
    [0, 'uint32', totalTimerTime],
    [1, 'uint16', numSessions],
  ])
}

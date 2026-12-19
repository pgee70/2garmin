// The small subset of the FIT profile this app needs.

/** Seconds between the Unix epoch and the FIT epoch (1989-12-31T00:00:00Z). */
export const FIT_EPOCH_OFFSET = 631065600

export const MESG = {
  fileId: 0,
  userProfile: 3,
  zonesTarget: 7,
  sport: 12,
  session: 18,
  lap: 19,
  record: 20,
  event: 21,
  deviceInfo: 23,
  activity: 34,
} as const

export const FIELD = {
  timestamp: 253,
  messageIndex: 254,
  fileId: { type: 0, manufacturer: 1, product: 2, serialNumber: 3, timeCreated: 4 },
  deviceInfo: { serialNumber: 3, manufacturer: 2, product: 4 },
  record: { heartRate: 3, cadence: 4, power: 7, temperature: 13 },
  session: { startTime: 2, avgHeartRate: 16, avgCadence: 18, avgPower: 20 },
} as const

export const MANUFACTURER_GARMIN = 1
export const GARMIN_PRODUCT_FENIX6S = 3288

/** FIT base type identifiers (the byte stored in field definitions). */
export const BaseType = {
  enum: 0x00,
  sint8: 0x01,
  uint8: 0x02,
  sint16: 0x83,
  uint16: 0x84,
  sint32: 0x85,
  uint32: 0x86,
  string: 0x07,
  float32: 0x88,
  float64: 0x89,
  uint8z: 0x0a,
  uint16z: 0x8b,
  uint32z: 0x8c,
  byte: 0x0d,
  sint64: 0x8e,
  uint64: 0x8f,
  uint64z: 0x90,
} as const

export type BaseTypeId = (typeof BaseType)[keyof typeof BaseType]

interface BaseTypeInfo {
  size: number
  /** Invalid sentinel, or null for types without a numeric sentinel. */
  invalid: number | bigint | null
}

const BASE_TYPE_INFO: Record<number, BaseTypeInfo> = {
  [BaseType.enum]: { size: 1, invalid: 0xff },
  [BaseType.sint8]: { size: 1, invalid: 0x7f },
  [BaseType.uint8]: { size: 1, invalid: 0xff },
  [BaseType.sint16]: { size: 2, invalid: 0x7fff },
  [BaseType.uint16]: { size: 2, invalid: 0xffff },
  [BaseType.sint32]: { size: 4, invalid: 0x7fffffff },
  [BaseType.uint32]: { size: 4, invalid: 0xffffffff },
  [BaseType.string]: { size: 1, invalid: null },
  [BaseType.float32]: { size: 4, invalid: null },
  [BaseType.float64]: { size: 8, invalid: null },
  [BaseType.uint8z]: { size: 1, invalid: 0 },
  [BaseType.uint16z]: { size: 2, invalid: 0 },
  [BaseType.uint32z]: { size: 4, invalid: 0 },
  [BaseType.byte]: { size: 1, invalid: 0xff },
  [BaseType.sint64]: { size: 8, invalid: 0x7fffffffffffffffn },
  [BaseType.uint64]: { size: 8, invalid: 0xffffffffffffffffn },
  [BaseType.uint64z]: { size: 8, invalid: 0n },
}

export function baseTypeInfo(baseType: number): BaseTypeInfo {
  // Unknown base types are treated as opaque bytes.
  return BASE_TYPE_INFO[baseType] ?? { size: 1, invalid: null }
}

export function fitTimeToDate(fitSeconds: number): Date {
  return new Date((fitSeconds + FIT_EPOCH_OFFSET) * 1000)
}

export function dateToFitTime(date: Date): number {
  return Math.floor(date.getTime() / 1000) - FIT_EPOCH_OFFSET
}

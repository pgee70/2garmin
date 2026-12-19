// Fixes MyWhoosh FIT activities so Garmin Connect fully processes them
// (training effect, VO2max, training load). Ported from mywhoosh2garmin's
// fitfix.go:
//
//  - session avg power / heart rate / cadence are missing → computed from records
//  - every record carries a fake temperature            → stripped
//  - unknown device manufacturer                        → spoofed to a Garmin Fenix 6S

import { decodeFit, encodeFit, getNumber, removeField, setField, type FitFile } from './codec'
import { BaseType, FIELD, GARMIN_PRODUCT_FENIX6S, MANUFACTURER_GARMIN, MESG } from './profile'

export const FAKE_SERIAL_NUMBER = 3420897194

export interface FixReport {
  records: number
  powerSamples: number
  heartRateSamples: number
  cadenceSamples: number
  temperaturesStripped: number
  avgPower?: number
  avgHeartRate?: number
  avgCadence?: number
  devicesSpoofed: number
}

const average = (values: number[]) => Math.floor(values.reduce((a, b) => a + b, 0) / values.length)

/** A session average needs fixing when it is missing, invalid or zero. */
const needsFix = (value: number | null) => value === null || value === 0

export function fixMyWhooshFitFile(file: FitFile): FixReport {
  const powers: number[] = []
  const heartRates: number[] = []
  const cadences: number[] = []
  let records = 0
  let temperaturesStripped = 0

  for (const m of file.messages) {
    if (m.global !== MESG.record) continue
    records++
    const power = getNumber(m, FIELD.record.power)
    const hr = getNumber(m, FIELD.record.heartRate)
    const cadence = getNumber(m, FIELD.record.cadence)
    if (power !== null) powers.push(power)
    if (hr !== null) heartRates.push(hr)
    if (cadence !== null) cadences.push(cadence)
    if (removeField(m, FIELD.record.temperature)) temperaturesStripped++
  }

  const report: FixReport = {
    records,
    powerSamples: powers.length,
    heartRateSamples: heartRates.length,
    cadenceSamples: cadences.length,
    temperaturesStripped,
    devicesSpoofed: 0,
  }

  for (const m of file.messages) {
    if (m.global !== MESG.session) continue
    if (needsFix(getNumber(m, FIELD.session.avgPower)) && powers.length > 0) {
      report.avgPower = average(powers)
      setField(m, FIELD.session.avgPower, BaseType.uint16, report.avgPower)
    }
    if (needsFix(getNumber(m, FIELD.session.avgHeartRate)) && heartRates.length > 0) {
      report.avgHeartRate = average(heartRates)
      setField(m, FIELD.session.avgHeartRate, BaseType.uint8, report.avgHeartRate)
    }
    if (needsFix(getNumber(m, FIELD.session.avgCadence)) && cadences.length > 0) {
      report.avgCadence = average(cadences)
      setField(m, FIELD.session.avgCadence, BaseType.uint8, report.avgCadence)
    }
  }

  for (const m of file.messages) {
    if (m.global === MESG.fileId) {
      setField(m, FIELD.fileId.manufacturer, BaseType.uint16, MANUFACTURER_GARMIN)
      setField(m, FIELD.fileId.product, BaseType.uint16, GARMIN_PRODUCT_FENIX6S)
      setField(m, FIELD.fileId.serialNumber, BaseType.uint32z, FAKE_SERIAL_NUMBER)
    } else if (m.global === MESG.deviceInfo) {
      setField(m, FIELD.deviceInfo.manufacturer, BaseType.uint16, MANUFACTURER_GARMIN)
      setField(m, FIELD.deviceInfo.product, BaseType.uint16, GARMIN_PRODUCT_FENIX6S)
      setField(m, FIELD.deviceInfo.serialNumber, BaseType.uint32z, FAKE_SERIAL_NUMBER)
      report.devicesSpoofed++
    }
  }

  return report
}

/** Decodes, fixes and re-encodes a MyWhoosh FIT file. */
export function fixMyWhooshFit(data: Uint8Array): { fit: Buffer; report: FixReport } {
  const file = decodeFit(data)
  if (!file.messages.some(m => m.global === MESG.fileId)) {
    throw new Error('not a FIT activity file (no file_id message)')
  }
  const report = fixMyWhooshFitFile(file)
  return { fit: encodeFit(file), report }
}

export function describeFix(report: FixReport): string {
  const parts = [
    `${report.records} records (power ${report.powerSamples}, HR ${report.heartRateSamples}, cadence ${report.cadenceSamples})`,
  ]
  if (report.avgPower !== undefined) parts.push(`avg power ${report.avgPower} W`)
  if (report.avgHeartRate !== undefined) parts.push(`avg HR ${report.avgHeartRate} bpm`)
  if (report.avgCadence !== undefined) parts.push(`avg cadence ${report.avgCadence} rpm`)
  if (report.temperaturesStripped)
    parts.push(`stripped ${report.temperaturesStripped} temperatures`)
  parts.push('device → Garmin Fenix 6S')
  return parts.join(', ')
}

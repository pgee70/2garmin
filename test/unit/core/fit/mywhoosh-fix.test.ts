import { describe, expect, it } from 'vitest'
import { decodeFit, encodeFit, getNumber, type FitFile } from '../../../../src/core/fit/codec'
import {
  describeFix,
  FAKE_SERIAL_NUMBER,
  fixMyWhooshFit,
} from '../../../../src/core/fit/mywhoosh-fix'
import {
  FIELD,
  GARMIN_PRODUCT_FENIX6S,
  MANUFACTURER_GARMIN,
  MESG,
} from '../../../../src/core/fit/profile'
import { readFitStartTime } from '../../../../src/core/fit/start-time'
import { fixture } from '../../../helpers/fixtures'

const of = (f: FitFile, global: number) => f.messages.filter(m => m.global === global)

describe('fixMyWhooshFit', () => {
  const input = fixture('fit', 'mywhoosh-sample.fit')
  const { fit, report } = fixMyWhooshFit(input)
  const fixed = decodeFit(fit)

  it('produces a valid FIT file', () => {
    expect(fixed.crcValid).toBe(true)
    expect(of(fixed, MESG.record)).toHaveLength(600)
  })

  it('computes missing session averages from records', () => {
    const session = of(fixed, MESG.session)[0]!
    // expected values computed independently from the generator's formulas
    const n = 600
    let power = 0
    let cadence = 0
    let hr = 0
    let hrCount = 0
    for (let i = 0; i < n; i++) {
      power += 150 + ((i * 7) % 120)
      cadence += 80 + (i % 15)
      if (i % 10 !== 0) {
        hr += 120 + (i % 40)
        hrCount++
      }
    }
    expect(getNumber(session, FIELD.session.avgPower)).toBe(Math.floor(power / n))
    expect(getNumber(session, FIELD.session.avgCadence)).toBe(Math.floor(cadence / n))
    expect(getNumber(session, FIELD.session.avgHeartRate)).toBe(Math.floor(hr / hrCount))
    expect(report.heartRateSamples).toBe(hrCount)
  })

  it('keeps existing session values untouched', () => {
    const session = of(fixed, MESG.session)[0]!
    expect(getNumber(session, 21)).toBe(269) // max_power
    expect(getNumber(session, 5)).toBe(2) // sport = cycling
  })

  it('strips temperature from every record', () => {
    expect(report.temperaturesStripped).toBe(600)
    for (const r of of(fixed, MESG.record)) {
      expect(getNumber(r, FIELD.record.temperature)).toBeNull()
    }
  })

  it('spoofs file_id and every device_info to a Garmin Fenix 6S', () => {
    const fileId = of(fixed, MESG.fileId)[0]!
    expect(getNumber(fileId, FIELD.fileId.manufacturer)).toBe(MANUFACTURER_GARMIN)
    expect(getNumber(fileId, FIELD.fileId.product)).toBe(GARMIN_PRODUCT_FENIX6S)
    expect(getNumber(fileId, FIELD.fileId.serialNumber)).toBe(FAKE_SERIAL_NUMBER)
    const devices = of(fixed, MESG.deviceInfo)
    expect(devices).toHaveLength(2)
    expect(report.devicesSpoofed).toBe(2)
    for (const d of devices) {
      expect(getNumber(d, FIELD.deviceInfo.manufacturer)).toBe(MANUFACTURER_GARMIN)
      expect(getNumber(d, FIELD.deviceInfo.product)).toBe(GARMIN_PRODUCT_FENIX6S)
      expect(getNumber(d, FIELD.deviceInfo.serialNumber)).toBe(FAKE_SERIAL_NUMBER)
    }
  })

  it('preserves the start time', () => {
    expect(readFitStartTime(fit)).toBe(readFitStartTime(input))
    expect(readFitStartTime(fit)).toBe(Date.parse('2026-11-02T06:30:00Z') / 1000)
  })

  it('matches the original Go implementation (mywhoosh2garmin fitfix.go)', () => {
    const goFixed = decodeFit(fixture('fit', 'mywhoosh-sample.go-fixed.fit'))
    const pick = (f: FitFile, global: number, fields: number[]) =>
      of(f, global).map(m => fields.map(n => getNumber(m, n)))

    expect(pick(fixed, MESG.session, [2, 5, 6, 7, 9, 16, 18, 20, 21])).toEqual(
      pick(goFixed, MESG.session, [2, 5, 6, 7, 9, 16, 18, 20, 21]),
    )
    expect(pick(fixed, MESG.fileId, [0, 1, 2, 3, 4])).toEqual(
      pick(goFixed, MESG.fileId, [0, 1, 2, 3, 4]),
    )
    expect(pick(fixed, MESG.deviceInfo, [0, 2, 3, 4, 5])).toEqual(
      pick(goFixed, MESG.deviceInfo, [0, 2, 3, 4, 5]),
    )
    expect(pick(fixed, MESG.record, [253, 2, 3, 4, 5, 6, 7, 13])).toEqual(
      pick(goFixed, MESG.record, [253, 2, 3, 4, 5, 6, 7, 13]),
    )
    expect(pick(fixed, MESG.lap, [253, 2, 9])).toEqual(pick(goFixed, MESG.lap, [253, 2, 9]))
  })

  it('describes the fix', () => {
    const text = describeFix(report)
    expect(text).toContain('600 records')
    expect(text).toContain('avg power')
    expect(text).toContain('Fenix 6S')
  })

  it('rejects files without a file_id message', () => {
    // a golden file with file_id stripped out
    const golden = decodeFit(fixture('fit', 'rowing-indoor.golden.fit'))
    golden.messages = golden.messages.filter(m => m.global !== MESG.fileId)
    expect(() => fixMyWhooshFit(encodeFit(golden))).toThrow(/no file_id/)
  })

  it('does not invent averages when there are no samples', () => {
    const golden = decodeFit(fixture('fit', 'rowing-indoor.golden.fit'))
    golden.messages = golden.messages.filter(m => m.global !== MESG.record)
    const result = fixMyWhooshFit(encodeFit(golden))
    expect(result.report.avgPower).toBeUndefined()
    expect(result.report.records).toBe(0)
  })
})

describe('readFitStartTime', () => {
  it('returns null for garbage', () => {
    expect(readFitStartTime(Buffer.from('nope'))).toBeNull()
  })

  it('falls back to the first record timestamp when there is no session', () => {
    const golden = decodeFit(fixture('fit', 'rowing-indoor.golden.fit'))
    const withSession = readFitStartTime(fixture('fit', 'rowing-indoor.golden.fit'))
    golden.messages = golden.messages.filter(m => m.global !== MESG.session)
    expect(readFitStartTime(encodeFit(golden))).toBe(withSession)
    golden.messages = golden.messages.filter(m => m.global !== MESG.record)
    expect(readFitStartTime(encodeFit(golden))).toBeNull()
  })
})

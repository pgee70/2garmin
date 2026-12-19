import { describe, expect, it } from 'vitest'
import {
  decodeFit,
  encodeFit,
  FitDecodeError,
  getField,
  getNumber,
  isFit,
  removeField,
  setField,
  type FitFile,
  type FitMessage,
} from '../../../../src/core/fit/codec'
import { fitCrc } from '../../../../src/core/fit/crc'
import { BaseType, MESG, dateToFitTime, fitTimeToDate } from '../../../../src/core/fit/profile'
import { fixture } from '../../../helpers/fixtures'

function message(global: number, local: number, littleEndian = true): FitMessage {
  return { global, local, littleEndian, fields: [], devFields: [] }
}

function file(messages: FitMessage[]): FitFile {
  return {
    header: { headerSize: 14, protocolVersion: 0x20, profileVersion: 2140 },
    messages,
    crcValid: true,
    trailing: new Uint8Array(),
  }
}

describe('fitCrc', () => {
  it('is 0 for empty input and matches a known vector', () => {
    expect(fitCrc(new Uint8Array())).toBe(0)
    // a valid FIT file's CRC over all bytes including the trailing CRC is 0
    const data = fixture('fit', 'mywhoosh-sample.fit')
    expect(fitCrc(data)).toBe(0)
  })
})

describe('decodeFit / encodeFit', () => {
  it('rejects non-FIT data', () => {
    expect(isFit(Buffer.from('hello world, not fit'))).toBe(false)
    expect(() => decodeFit(Buffer.from('hello world, not fit'))).toThrow(FitDecodeError)
  })

  it('detects truncated files', () => {
    const data = fixture('fit', 'mywhoosh-sample.fit')
    expect(() => decodeFit(data.subarray(0, data.length - 100))).toThrow(/truncated/)
  })

  it('reports data messages without a definition', () => {
    const header = Buffer.alloc(14)
    header[0] = 14
    header[1] = 0x20
    header.writeUInt32LE(1, 4)
    header.write('.FIT', 8, 'ascii')
    const data = Buffer.concat([header, Buffer.from([0x03]), Buffer.alloc(2)])
    expect(() => decodeFit(data)).toThrow(/undefined local type 3/)
  })

  it('round-trips a real-world-shaped file byte-for-byte in content', () => {
    const data = fixture('fit', 'mywhoosh-sample.fit')
    const decoded = decodeFit(data)
    expect(decoded.crcValid).toBe(true)
    const reencoded = encodeFit(decoded)
    const again = decodeFit(reencoded)
    expect(again.crcValid).toBe(true)
    expect(again.messages).toEqual(decoded.messages)
    // header CRC is computed
    expect(reencoded.readUInt16LE(12)).toBe(fitCrc(reencoded, 0, 12))
  })

  it('round-trips the 900+ message golden TCX conversion', () => {
    const data = fixture('fit', 'rowing-indoor.golden.fit')
    const decoded = decodeFit(data)
    expect(decoded.crcValid).toBe(true)
    expect(decodeFit(encodeFit(decoded)).messages).toEqual(decoded.messages)
  })

  it('flags a corrupted CRC without failing', () => {
    const data = Buffer.from(fixture('fit', 'mywhoosh-sample.fit'))
    data[data.length - 1] = data[data.length - 1]! ^ 0xff
    expect(decodeFit(data).crcValid).toBe(false)
  })

  it('preserves big-endian messages, developer fields, compressed timestamps and trailing bytes', () => {
    const be = message(MESG.record, 0, false)
    setField(be, 253, BaseType.uint32, 1_000_000)
    setField(be, 7, BaseType.uint16, 250)
    be.devFields.push({ def: { num: 0, size: 2, devIndex: 0 }, raw: new Uint8Array([1, 2]) })

    const compressed = message(MESG.record, 1)
    setField(compressed, 7, BaseType.uint16, 260)
    compressed.timeOffset = 17

    const f = file([be, compressed])
    f.trailing = new Uint8Array([9, 9, 9])
    const decoded = decodeFit(encodeFit(f))

    expect(decoded.messages).toHaveLength(2)
    expect(decoded.messages[0]!.littleEndian).toBe(false)
    expect(getNumber(decoded.messages[0]!, 7)).toBe(250)
    expect(getNumber(decoded.messages[0]!, 253)).toBe(1_000_000)
    expect(Array.from(decoded.messages[0]!.devFields[0]!.raw)).toEqual([1, 2])
    expect(decoded.messages[1]!.timeOffset).toBe(17)
    expect(getNumber(decoded.messages[1]!, 7)).toBe(260)
    expect(Array.from(decoded.trailing)).toEqual([9, 9, 9])
  })

  it('re-emits definitions only when a local layout changes', () => {
    const a = message(MESG.record, 0)
    setField(a, 7, BaseType.uint16, 1)
    const b = message(MESG.record, 0)
    setField(b, 7, BaseType.uint16, 2)
    const c = message(MESG.session, 0)
    setField(c, 20, BaseType.uint16, 3)
    const d = message(MESG.record, 0)
    setField(d, 7, BaseType.uint16, 4)
    const out = encodeFit(file([a, b, c, d]))
    // count definition headers (0x40) — record, session, record again
    const decoded = decodeFit(out)
    expect(decoded.messages.map(m => getNumber(m, m.global === MESG.session ? 20 : 7))).toEqual([
      1, 2, 3, 4,
    ])
    const defs = out.subarray(14, out.length - 2).filter((byte, i, arr) => {
      // definition headers are the bytes at message boundaries; approximate by
      // counting 0x40 headers followed by reserved 0 + arch 0
      return byte === 0x40 && arr[i + 1] === 0 && arr[i + 2] === 0
    })
    expect(defs.length).toBe(3)
  })
})

describe('field accessors', () => {
  it('reads values per base type and treats sentinels as missing', () => {
    const m = message(MESG.record, 0)
    setField(m, 1, BaseType.sint8, -5)
    setField(m, 2, BaseType.sint16, -300)
    setField(m, 3, BaseType.sint32, -70000)
    setField(m, 4, BaseType.uint32z, 0) // uint32z invalid sentinel is 0
    setField(m, 5, BaseType.float32, 1.5)
    setField(m, 6, BaseType.float64, 2.25)
    setField(m, 7, BaseType.uint64, 42)
    setField(m, 8, BaseType.sint64, -42)
    setField(m, 9, BaseType.uint8, 0xff)
    setField(m, 10, BaseType.uint16z, 7)
    expect(getNumber(m, 1)).toBe(-5)
    expect(getNumber(m, 2)).toBe(-300)
    expect(getNumber(m, 3)).toBe(-70000)
    expect(getNumber(m, 4)).toBeNull()
    expect(getNumber(m, 5)).toBe(1.5)
    expect(getNumber(m, 6)).toBe(2.25)
    expect(getField(m, 7)).toBe(42n)
    expect(getField(m, 8)).toBe(-42n)
    expect(getNumber(m, 9)).toBeNull()
    expect(getNumber(m, 10)).toBe(7)
    expect(getNumber(m, 99)).toBeNull()
  })

  it('treats all-0xFF floats as invalid', () => {
    const m = message(MESG.record, 0)
    m.fields.push({
      def: { num: 1, size: 4, baseType: BaseType.float32 },
      raw: new Uint8Array([255, 255, 255, 255]),
    })
    expect(getField(m, 1)).toBeNull()
  })

  it('reads strings up to the NUL terminator', () => {
    const m = message(1, 0)
    m.fields.push({
      def: { num: 0, size: 8, baseType: BaseType.string },
      raw: new Uint8Array([...Buffer.from('Zwift'), 0, 0, 0]),
    })
    m.fields.push({
      def: { num: 1, size: 2, baseType: BaseType.string },
      raw: new Uint8Array([0, 0]),
    })
    expect(getField(m, 0)).toBe('Zwift')
    expect(getField(m, 1)).toBeNull()
    expect(getNumber(m, 0)).toBeNull()
  })

  it('replaces and removes fields', () => {
    const m = message(MESG.session, 0)
    setField(m, 20, BaseType.uint16, 100)
    setField(m, 20, BaseType.uint16, 200)
    expect(m.fields).toHaveLength(1)
    expect(getNumber(m, 20)).toBe(200)
    expect(removeField(m, 20)).toBe(true)
    expect(removeField(m, 20)).toBe(false)
    expect(getNumber(m, 20)).toBeNull()
  })

  it('handles fields shorter than their base type', () => {
    const m = message(MESG.record, 0)
    m.fields.push({ def: { num: 1, size: 1, baseType: BaseType.uint16 }, raw: new Uint8Array([1]) })
    m.fields.push({ def: { num: 2, size: 0, baseType: BaseType.uint8 }, raw: new Uint8Array() })
    expect(getField(m, 1)).toBeNull()
    expect(getField(m, 2)).toBeNull()
  })

  it('rejects messages that cannot be encoded', () => {
    const m = message(MESG.record, 0)
    m.fields.push({ def: { num: 1, size: 0, baseType: 0x0d }, raw: new Uint8Array(300) })
    expect(() => encodeFit(file([m]))).toThrow(/too large/)
  })
})

describe('FIT time helpers', () => {
  it('converts between FIT and JS dates', () => {
    const date = new Date('2026-01-02T03:04:05Z')
    expect(fitTimeToDate(dateToFitTime(date)).toISOString()).toBe(date.toISOString())
  })
})

// Lossless, profile-agnostic FIT decoder/encoder.
//
// Messages are kept as raw field bytes (in each message's own endianness) so
// that a file can be decoded, selectively patched and re-encoded without
// touching anything we do not understand: unknown messages, developer fields,
// arrays and strings all round-trip byte-for-byte. The encoder re-emits a
// definition message whenever the layout of a local message type changes,
// which lets callers add or remove fields freely.

import { fitCrc } from './crc'
import { baseTypeInfo } from './profile'

export interface FieldDef {
  num: number
  size: number
  baseType: number
}

export interface DevFieldDef {
  num: number
  size: number
  devIndex: number
}

export interface FitField {
  def: FieldDef
  raw: Uint8Array
}

export interface FitDevField {
  def: DevFieldDef
  raw: Uint8Array
}

export interface FitMessage {
  global: number
  local: number
  littleEndian: boolean
  fields: FitField[]
  devFields: FitDevField[]
  /** Present when the message used a compressed-timestamp header. */
  timeOffset?: number
}

export interface FitHeader {
  headerSize: number
  protocolVersion: number
  profileVersion: number
}

export interface FitFile {
  header: FitHeader
  messages: FitMessage[]
  /** Whether the file CRC matched when decoded. */
  crcValid: boolean
  /** Bytes after the first FIT file (e.g. chained files), preserved verbatim. */
  trailing: Uint8Array
}

export class FitDecodeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FitDecodeError'
  }
}

interface LocalDefinition {
  global: number
  littleEndian: boolean
  fields: FieldDef[]
  devFields: DevFieldDef[]
}

export function isFit(data: Uint8Array): boolean {
  return (
    data.length >= 12 &&
    (data[0] === 12 || data[0] === 14) &&
    String.fromCharCode(data[8]!, data[9]!, data[10]!, data[11]!) === '.FIT'
  )
}

export function decodeFit(input: Uint8Array): FitFile {
  const data = input
  if (!isFit(data)) throw new FitDecodeError('not a FIT file (bad header or signature)')
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)

  const headerSize = data[0]!
  const header: FitHeader = {
    headerSize,
    protocolVersion: data[1]!,
    profileVersion: view.getUint16(2, true),
  }
  const dataSize = view.getUint32(4, true)
  const dataEnd = headerSize + dataSize
  if (dataEnd > data.length) {
    throw new FitDecodeError(
      `FIT file is truncated (needs ${dataEnd + 2} bytes, has ${data.length})`,
    )
  }
  const crcValid =
    dataEnd + 2 <= data.length && fitCrc(data, 0, dataEnd) === view.getUint16(dataEnd, true)

  const defs: (LocalDefinition | undefined)[] = new Array(16)
  const messages: FitMessage[] = []
  let pos = headerSize

  const need = (n: number) => {
    if (pos + n > dataEnd) throw new FitDecodeError(`unexpected end of FIT data at byte ${pos}`)
  }

  while (pos < dataEnd) {
    const recordHeader = data[pos++]!

    if ((recordHeader & 0x80) === 0 && (recordHeader & 0x40) !== 0) {
      // definition message
      const local = recordHeader & 0x0f
      const hasDev = (recordHeader & 0x20) !== 0
      need(5)
      const littleEndian = data[pos + 1] === 0
      const global = view.getUint16(pos + 2, littleEndian)
      const numFields = data[pos + 4]!
      pos += 5
      need(numFields * 3)
      const fields: FieldDef[] = []
      for (let i = 0; i < numFields; i++) {
        fields.push({ num: data[pos]!, size: data[pos + 1]!, baseType: data[pos + 2]! })
        pos += 3
      }
      const devFields: DevFieldDef[] = []
      if (hasDev) {
        need(1)
        const numDev = data[pos++]!
        need(numDev * 3)
        for (let i = 0; i < numDev; i++) {
          devFields.push({ num: data[pos]!, size: data[pos + 1]!, devIndex: data[pos + 2]! })
          pos += 3
        }
      }
      defs[local] = { global, littleEndian, fields, devFields }
      continue
    }

    let local: number
    let timeOffset: number | undefined
    if (recordHeader & 0x80) {
      local = (recordHeader >> 5) & 0x03
      timeOffset = recordHeader & 0x1f
    } else {
      local = recordHeader & 0x0f
    }
    const def = defs[local]
    if (!def)
      throw new FitDecodeError(`data message for undefined local type ${local} at byte ${pos - 1}`)

    const fields: FitField[] = []
    for (const fd of def.fields) {
      need(fd.size)
      fields.push({ def: { ...fd }, raw: data.slice(pos, pos + fd.size) })
      pos += fd.size
    }
    const devFields: FitDevField[] = []
    for (const dd of def.devFields) {
      need(dd.size)
      devFields.push({ def: { ...dd }, raw: data.slice(pos, pos + dd.size) })
      pos += dd.size
    }
    const message: FitMessage = {
      global: def.global,
      local,
      littleEndian: def.littleEndian,
      fields,
      devFields,
    }
    if (timeOffset !== undefined) message.timeOffset = timeOffset
    messages.push(message)
  }

  return { header, messages, crcValid, trailing: data.slice(Math.min(dataEnd + 2, data.length)) }
}

function layoutKey(m: FitMessage): string {
  const f = m.fields.map(x => `${x.def.num}:${x.raw.length}:${x.def.baseType}`).join(',')
  const d = m.devFields.map(x => `${x.def.num}:${x.raw.length}:${x.def.devIndex}`).join(',')
  return `${m.global}|${m.littleEndian ? 1 : 0}|${f}|${d}`
}

export function encodeFit(file: FitFile): Buffer {
  const chunks: Buffer[] = []
  const current = new Map<number, string>()

  for (const m of file.messages) {
    if (m.fields.length > 255 || m.devFields.length > 255) {
      throw new Error(`message ${m.global} has too many fields`)
    }
    const compressed = m.timeOffset !== undefined && m.local <= 3
    const local = m.local & 0x0f
    const key = layoutKey(m)
    if (current.get(local) !== key) {
      const hasDev = m.devFields.length > 0
      const def = Buffer.alloc(6 + m.fields.length * 3 + (hasDev ? 1 + m.devFields.length * 3 : 0))
      def[0] = 0x40 | local | (hasDev ? 0x20 : 0)
      def[1] = 0
      def[2] = m.littleEndian ? 0 : 1
      if (m.littleEndian) def.writeUInt16LE(m.global, 3)
      else def.writeUInt16BE(m.global, 3)
      def[5] = m.fields.length
      let p = 6
      for (const f of m.fields) {
        if (f.raw.length > 255)
          throw new Error(`field ${f.def.num} of message ${m.global} is too large`)
        def[p++] = f.def.num
        def[p++] = f.raw.length
        def[p++] = f.def.baseType
      }
      if (hasDev) {
        def[p++] = m.devFields.length
        for (const d of m.devFields) {
          def[p++] = d.def.num
          def[p++] = d.raw.length
          def[p++] = d.def.devIndex
        }
      }
      chunks.push(def)
      current.set(local, key)
    }
    const recordHeader = compressed ? 0x80 | (local << 5) | (m.timeOffset! & 0x1f) : local
    chunks.push(Buffer.from([recordHeader]))
    for (const f of m.fields) chunks.push(Buffer.from(f.raw))
    for (const d of m.devFields) chunks.push(Buffer.from(d.raw))
  }

  const body = Buffer.concat(chunks)
  const header = Buffer.alloc(14)
  header[0] = 14
  header[1] = file.header.protocolVersion
  header.writeUInt16LE(file.header.profileVersion, 2)
  header.writeUInt32LE(body.length, 4)
  header.write('.FIT', 8, 'ascii')
  header.writeUInt16LE(fitCrc(header, 0, 12), 12)

  const withoutCrc = Buffer.concat([header, body])
  const crc = Buffer.alloc(2)
  crc.writeUInt16LE(fitCrc(withoutCrc), 0)
  return Buffer.concat([withoutCrc, crc, Buffer.from(file.trailing)])
}

// ---------------------------------------------------------------------------
// Field accessors
// ---------------------------------------------------------------------------

export type FieldValue = number | bigint | string

function readElement(
  raw: Uint8Array,
  offset: number,
  baseType: number,
  le: boolean,
): number | bigint {
  const v = new DataView(raw.buffer, raw.byteOffset, raw.byteLength)
  switch (baseType) {
    case 0x01:
      return v.getInt8(offset)
    case 0x83:
      return v.getInt16(offset, le)
    case 0x84:
    case 0x8b:
      return v.getUint16(offset, le)
    case 0x85:
      return v.getInt32(offset, le)
    case 0x86:
    case 0x8c:
      return v.getUint32(offset, le)
    case 0x88:
      return v.getFloat32(offset, le)
    case 0x89:
      return v.getFloat64(offset, le)
    case 0x8e:
      return v.getBigInt64(offset, le)
    case 0x8f:
    case 0x90:
      return v.getBigUint64(offset, le)
    default:
      return v.getUint8(offset)
  }
}

function isInvalid(value: number | bigint, raw: Uint8Array, baseType: number): boolean {
  if (baseType === 0x88 || baseType === 0x89) {
    // floats are invalid when all bytes are 0xFF
    return raw.every(b => b === 0xff)
  }
  return value === baseTypeInfo(baseType).invalid
}

export function findField(message: FitMessage, num: number): FitField | undefined {
  return message.fields.find(f => f.def.num === num)
}

/** Returns the (first element of the) field value, or null if absent/invalid. */
export function getField(message: FitMessage, num: number): FieldValue | null {
  const field = findField(message, num)
  if (!field || field.raw.length === 0) return null
  const { baseType } = field.def
  if (baseType === 0x07) {
    const end = field.raw.indexOf(0)
    const text = Buffer.from(field.raw.subarray(0, end === -1 ? field.raw.length : end)).toString(
      'utf8',
    )
    return text.length ? text : null
  }
  const size = baseTypeInfo(baseType).size
  if (field.raw.length < size) return null
  const value = readElement(field.raw, 0, baseType, message.littleEndian)
  return isInvalid(value, field.raw.subarray(0, size), baseType) ? null : value
}

export function getNumber(message: FitMessage, num: number): number | null {
  const value = getField(message, num)
  if (value === null || typeof value === 'string') return null
  return Number(value)
}

function encodeScalar(baseType: number, value: number, le: boolean): Uint8Array {
  const size = baseTypeInfo(baseType).size
  const buf = new Uint8Array(size)
  const v = new DataView(buf.buffer)
  switch (baseType) {
    case 0x01:
      v.setInt8(0, value)
      break
    case 0x83:
      v.setInt16(0, value, le)
      break
    case 0x84:
    case 0x8b:
      v.setUint16(0, value, le)
      break
    case 0x85:
      v.setInt32(0, value, le)
      break
    case 0x86:
    case 0x8c:
      v.setUint32(0, value >>> 0, le)
      break
    case 0x88:
      v.setFloat32(0, value, le)
      break
    case 0x89:
      v.setFloat64(0, value, le)
      break
    case 0x8e:
      v.setBigInt64(0, BigInt(value), le)
      break
    case 0x8f:
    case 0x90:
      v.setBigUint64(0, BigInt(value), le)
      break
    default:
      v.setUint8(0, value)
  }
  return buf
}

/**
 * Sets a scalar numeric field, replacing an existing field with the same
 * number or appending a new one.
 */
export function setField(message: FitMessage, num: number, baseType: number, value: number): void {
  const raw = encodeScalar(baseType, value, message.littleEndian)
  const def: FieldDef = { num, size: raw.length, baseType }
  const existing = message.fields.findIndex(f => f.def.num === num)
  if (existing >= 0) message.fields[existing] = { def, raw }
  else message.fields.push({ def, raw })
}

export function removeField(message: FitMessage, num: number): boolean {
  const before = message.fields.length
  message.fields = message.fields.filter(f => f.def.num !== num)
  return message.fields.length !== before
}

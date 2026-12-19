import fs from 'node:fs'
import path from 'node:path'

export type FetchFn = typeof fetch

export type SleepFn = (ms: number) => Promise<void>

export const sleep: SleepFn = ms => new Promise(resolve => setTimeout(resolve, ms))

/** Random integer in [min, max]. */
export function randomBetween(min: number, max: number, random = Math.random): number {
  const lo = Math.ceil(min)
  const hi = Math.floor(max)
  return Math.floor(random() * (hi - lo + 1)) + lo
}

export class CancelledError extends Error {
  constructor() {
    super('Cancelled.')
    this.name = 'CancelledError'
  }
}

/** Raised when a source needs the user to (re)connect their account. */
export class AuthRequiredError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'AuthRequiredError'
  }
}

export function throwIfCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new CancelledError()
}

/** Truncates a response body for inclusion in an error message. */
export function snippet(text: string, max = 300): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max)}…` : flat
}

/**
 * Reads a JSON file, returning `fallback` when it does not exist. A file that
 * exists but cannot be parsed is moved aside (`<file>.corrupt-<time>`) rather
 * than silently overwritten by the next write.
 */
export function readJson<T>(file: string, fallback: T): T {
  let text: string
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    return fallback
  }
  try {
    return JSON.parse(text) as T
  } catch {
    const aside = `${file}.corrupt-${Date.now()}`
    try {
      fs.renameSync(file, aside)
      console.warn(`2Garmin: ${file} was not valid JSON and was moved to ${aside}`)
    } catch {
      /* best effort */
    }
    return fallback
  }
}

/** Writes JSON atomically (temp file + rename) with private permissions. */
export function writeJson(file: string, value: unknown): void {
  writeFileAtomic(file, JSON.stringify(value, null, 2))
}

export function writeFileAtomic(file: string, data: string | Uint8Array): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const tmp = `${file}.${process.pid}.tmp`
  fs.writeFileSync(tmp, data, { mode: 0o600 })
  fs.renameSync(tmp, file)
}

export function sanitizeFileName(name: string): string {
  return name
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .replace(/\.+$/, '')
}

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const FIXTURES = path.resolve(__dirname, '../fixtures')

export function fixture(...parts: string[]): Buffer {
  return fs.readFileSync(path.join(FIXTURES, ...parts))
}

export function fixtureText(...parts: string[]): string {
  return fs.readFileSync(path.join(FIXTURES, ...parts), 'utf8')
}

export function tempDir(prefix = '2garmin-test-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
}

export const TEST_PROFILE = { age: 40, weightKg: 75, vo2max: 45 }

/** Matches the env used to generate the golden files with the original converter. */
export const GOLDEN_OPTIONS = {
  timeZone: 'Europe/Berlin',
  profile: TEST_PROFILE,
  fallbackLatitude: 52.5163,
  fallbackLongitude: 13.3777,
}

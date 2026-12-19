// Settings are stored only by the app (settings.json in the data folder),
// falling back to built-in defaults. Secrets are encrypted with a SecretCodec
// (Electron's safeStorage → macOS Keychain / Windows DPAPI / libsecret).

import { isValidTimezone } from '../fit/timezone'
import { SPORT_TYPES, sportType, type SportType } from '../strava/sport-types'
import { readJson, writeJson } from '../util'
import {
  SECRET_KEYS,
  SETTING_KEYS,
  type SettingKey,
  type SettingOrigin,
  type SettingsValues,
  type SettingView,
} from '../../shared/types'

export interface SecretCodec {
  /** Whether values are really encrypted (false → stored base64 only). */
  readonly secure: boolean
  encrypt(plain: string): Promise<string>
  /** `reEncrypt` signals the key was rotated and the value should be stored again. */
  decrypt(stored: string): Promise<{ value: string; reEncrypt?: boolean }>
}

export const base64Codec: SecretCodec = {
  secure: false,
  encrypt: async plain => Buffer.from(plain, 'utf8').toString('base64'),
  decrypt: async stored => ({ value: Buffer.from(stored, 'base64').toString('utf8') }),
}

export function systemTimezone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
}

export function defaultSettings(): Record<SettingKey, string> {
  return {
    GARMIN_EMAIL: '',
    GARMIN_PASSWORD: '',
    GARMIN_DOMAIN: 'garmin.com',
    MYWHOOSH_EMAIL: '',
    MYWHOOSH_PASSWORD: '',
    MYWHOOSH_DAYS: '30',
    STRAVA_SPORT_TYPE: 'Rowing',
    AGE: '40',
    WEIGHT_KG: '75',
    VO2MAX: '45',
    TIMEZONE: systemTimezone(),
    DEFAULT_LATITUDE: '',
    DEFAULT_LONGITUDE: '',
  }
}

interface StoredSettings {
  values?: Partial<Record<SettingKey, string>>
  secrets?: Partial<Record<SettingKey, string>>
  /** Which codec encrypted `secrets` ('secure' = OS keychain, 'base64'). */
  codec?: 'secure' | 'base64'
}

export interface SettingsStoreOptions {
  /** settings.json written by the app. */
  file: string
  codec?: SecretCodec
}

export class SettingsStore {
  private readonly codec: SecretCodec
  /** Decrypted secrets, loaded once by `load()` (decryption is asynchronous). */
  private secrets: SettingsValues = {}

  constructor(private readonly opts: SettingsStoreOptions) {
    this.codec = opts.codec ?? base64Codec
  }

  private get codecName(): 'secure' | 'base64' {
    return this.codec.secure ? 'secure' : 'base64'
  }

  private readStored(): StoredSettings {
    return readJson<StoredSettings>(this.opts.file, {})
  }

  /** Decrypts the saved secrets into memory. Call once before reading settings. */
  async load(): Promise<void> {
    const stored = this.readStored()
    this.secrets = {}
    // secrets written by a different codec (e.g. keychain unavailable this
    // launch) cannot be decoded meaningfully: treat them as not set
    if (stored.codec && stored.codec !== this.codecName) return
    let reEncrypt = false
    for (const [key, enc] of Object.entries(stored.secrets ?? {}) as [SettingKey, string][]) {
      if (!SECRET_KEYS.includes(key)) continue
      try {
        const decrypted = await this.codec.decrypt(enc)
        this.secrets[key] = decrypted.value
        if (decrypted.reEncrypt) reEncrypt = true
      } catch {
        // undecryptable (e.g. keychain changed): ignore the stored secret
      }
    }
    if (reEncrypt) await this.save({ ...this.secrets })
  }

  /** Values saved from the app (secrets as loaded). */
  appValues(): SettingsValues {
    const stored = this.readStored()
    return { ...(stored.values ?? {}), ...this.secrets }
  }

  resolve(): { values: Record<SettingKey, string>; origins: Record<SettingKey, SettingOrigin> } {
    const saved = this.appValues()
    const defaults = defaultSettings()
    const values = {} as Record<SettingKey, string>
    const origins = {} as Record<SettingKey, SettingOrigin>
    for (const key of SETTING_KEYS) {
      const value = saved[key]
      const isSaved = value !== undefined && value !== ''
      values[key] = isSaved ? value : defaults[key]
      origins[key] = isSaved ? 'app' : 'default'
    }
    return { values, origins }
  }

  get(key: SettingKey): string {
    return this.resolve().values[key]
  }

  /** Settings for the renderer: secrets are reduced to `hasValue`. */
  views(): SettingView[] {
    const { values, origins } = this.resolve()
    return SETTING_KEYS.map(key => {
      const secret = SECRET_KEYS.includes(key)
      return {
        key,
        value: secret ? '' : values[key],
        hasValue: values[key] !== '',
        origin: origins[key],
        secret,
      }
    })
  }

  /**
   * Saves values (secrets are encrypted): a missing key is left unchanged, an
   * empty string removes the saved value (falling back to the default).
   */
  async save(update: SettingsValues): Promise<void> {
    const errors = validateSettings(update)
    if (errors.length) throw new Error(errors.join(' '))
    const encrypted: Partial<Record<SettingKey, string>> = {}
    for (const key of Object.keys(update) as SettingKey[]) {
      // passwords may legitimately start or end with spaces: never trimmed
      const value = update[key] ?? ''
      if (SECRET_KEYS.includes(key) && value !== '')
        encrypted[key] = await this.codec.encrypt(value)
    }
    this.write(update, encrypted)
  }

  /** Saves non-secret values synchronously (e.g. a remembered email address). */
  saveValues(update: SettingsValues): void {
    if (Object.keys(update).some(key => SECRET_KEYS.includes(key as SettingKey))) {
      throw new Error('saveValues cannot store secrets; use save()')
    }
    const errors = validateSettings(update)
    if (errors.length) throw new Error(errors.join(' '))
    this.write(update, {})
  }

  /** Synchronous read-modify-write of settings.json. */
  private write(update: SettingsValues, encrypted: Partial<Record<SettingKey, string>>): void {
    const stored = this.readStored()
    const values = { ...(stored.values ?? {}) }
    // re-encrypting is impossible across codecs: drop secrets from another codec
    const sameCodec = !stored.codec || stored.codec === this.codecName
    const secrets = sameCodec ? { ...(stored.secrets ?? {}) } : {}
    if (!sameCodec) this.secrets = {}
    for (const key of Object.keys(update) as SettingKey[]) {
      if (!SETTING_KEYS.includes(key)) continue
      if (SECRET_KEYS.includes(key)) {
        delete secrets[key]
        delete this.secrets[key]
        if (encrypted[key]) {
          secrets[key] = encrypted[key]
          this.secrets[key] = update[key]!
        }
        continue
      }
      const value = (update[key] ?? '').trim()
      delete values[key]
      if (value !== '') values[key] = value
    }
    writeJson(this.opts.file, { values, secrets, codec: this.codecName })
  }
}

function numberIn(value: string | undefined, min: number, max: number): boolean {
  if (value === undefined || value.trim() === '') return true
  const n = Number(value)
  return Number.isFinite(n) && n >= min && n <= max
}

export function validateSettings(values: SettingsValues): string[] {
  const errors: string[] = []
  if (!numberIn(values.AGE, 5, 110)) errors.push('Age must be between 5 and 110.')
  if (!numberIn(values.WEIGHT_KG, 20, 300)) errors.push('Weight must be between 20 and 300 kg.')
  if (!numberIn(values.VO2MAX, 10, 100)) errors.push('VO2max must be between 10 and 100.')
  if (!numberIn(values.MYWHOOSH_DAYS, 0, 3650))
    errors.push('MyWhoosh days must be between 0 (all) and 3650.')
  if (!numberIn(values.DEFAULT_LATITUDE, -90, 90))
    errors.push('Latitude must be between -90 and 90.')
  if (!numberIn(values.DEFAULT_LONGITUDE, -180, 180))
    errors.push('Longitude must be between -180 and 180.')
  if (values.TIMEZONE && !isValidTimezone(values.TIMEZONE))
    errors.push(`Unknown timezone "${values.TIMEZONE}".`)
  if (
    values.STRAVA_SPORT_TYPE &&
    !SPORT_TYPES.some(s => s.stravaType === values.STRAVA_SPORT_TYPE)
  ) {
    errors.push(`Unknown Strava sport type "${values.STRAVA_SPORT_TYPE}".`)
  }
  if (values.GARMIN_DOMAIN && !['garmin.com', 'garmin.cn'].includes(values.GARMIN_DOMAIN)) {
    errors.push('Garmin domain must be garmin.com or garmin.cn.')
  }
  return errors
}

export interface ConversionConfig {
  profile: { age: number; weightKg: number; vo2max: number }
  timeZone: string
  fallbackLatitude: number
  fallbackLongitude: number
}

const numberOr = (value: string, fallback: number) => {
  const n = parseFloat(value)
  return Number.isFinite(n) ? n : fallback
}

export function conversionConfig(values: Record<SettingKey, string>): ConversionConfig {
  const defaults = defaultSettings()
  return {
    profile: {
      age: numberOr(values.AGE, Number(defaults.AGE)),
      weightKg: numberOr(values.WEIGHT_KG, Number(defaults.WEIGHT_KG)),
      vo2max: numberOr(values.VO2MAX, Number(defaults.VO2MAX)),
    },
    timeZone: isValidTimezone(values.TIMEZONE) ? values.TIMEZONE : systemTimezone(),
    fallbackLatitude: numberOr(values.DEFAULT_LATITUDE, 0),
    fallbackLongitude: numberOr(values.DEFAULT_LONGITUDE, 0),
  }
}

export function stravaSport(values: Record<SettingKey, string>): SportType {
  return sportType(values.STRAVA_SPORT_TYPE)
}

import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  base64Codec,
  conversionConfig,
  defaultSettings,
  SettingsStore,
  stravaSport,
  systemTimezone,
  validateSettings,
  type SecretCodec,
} from '../../../src/core/config/settings'
import { DEFAULT_ENDPOINTS, garminUrl, resolveEndpoints } from '../../../src/core/endpoints'
import { tempDir } from '../../helpers/fixtures'

let dir: string
beforeEach(() => {
  dir = tempDir()
})
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true })
})

const reverseCodec: SecretCodec = {
  secure: true,
  encrypt: async s => `enc:${[...s].reverse().join('')}`,
  // 'old:' marks a value encrypted with a rotated key that should be re-encrypted
  decrypt: async s => {
    if (!s.startsWith('enc:') && !s.startsWith('old:')) throw new Error('bad')
    return { value: [...s.slice(4)].reverse().join(''), reEncrypt: s.startsWith('old:') }
  },
}

function store(codec: SecretCodec = reverseCodec) {
  return new SettingsStore({ file: path.join(dir, 'settings.json'), codec })
}

/** A store as the app uses it: secrets loaded from disk. */
async function loaded(codec: SecretCodec = reverseCodec) {
  const s = store(codec)
  await s.load()
  return s
}

describe('SettingsStore', () => {
  it('falls back to defaults', () => {
    const { values, origins } = store().resolve()
    expect(values).toEqual(defaultSettings())
    expect(origins.AGE).toBe('default')
  })

  it('uses saved values over defaults and ignores .env files and the environment', async () => {
    fs.writeFileSync(path.join(dir, '.env'), 'AGE=60\nVO2MAX=50\n')
    process.env.WEIGHT_KG = '70'
    try {
      const s = store()
      await s.save({ AGE: '33' })
      const { values, origins } = s.resolve()
      expect(values.AGE).toBe('33')
      expect(origins.AGE).toBe('app')
      expect(values.VO2MAX).toBe(defaultSettings().VO2MAX)
      expect(values.WEIGHT_KG).toBe(defaultSettings().WEIGHT_KG)
      expect(origins.WEIGHT_KG).toBe('default')
    } finally {
      delete process.env.WEIGHT_KG
    }
  })

  it('encrypts secrets at rest and never exposes them in views', async () => {
    const s = store()
    await s.save({ GARMIN_PASSWORD: 'hunter2', GARMIN_EMAIL: 'me@example.com' })
    const raw = fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')
    expect(raw).not.toContain('hunter2')
    expect(raw).toContain('enc:2retnuh')
    expect(s.get('GARMIN_PASSWORD')).toBe('hunter2')
    expect((await loaded()).get('GARMIN_PASSWORD')).toBe('hunter2')
    // not readable until loaded
    expect(store().get('GARMIN_PASSWORD')).toBe('')
    const view = s.views().find(v => v.key === 'GARMIN_PASSWORD')!
    expect(view).toMatchObject({ value: '', hasValue: true, secret: true, origin: 'app' })
    expect(s.views().find(v => v.key === 'GARMIN_EMAIL')!.value).toBe('me@example.com')
  })

  it('ignores secrets written by a different codec and keeps passwords verbatim', async () => {
    await store().save({ GARMIN_PASSWORD: '  spaced pw  ', AGE: ' 40 ' })
    const s = await loaded()
    expect(s.get('GARMIN_PASSWORD')).toBe('  spaced pw  ')
    expect(s.get('AGE')).toBe('40')
    const plain = await loaded(base64Codec)
    expect(plain.get('GARMIN_PASSWORD')).toBe('')
    expect(plain.get('AGE')).toBe('40')
    // saving with another codec drops the unreadable secrets instead of mixing codecs
    plain.saveValues({ VO2MAX: '50' })
    expect((await loaded()).get('GARMIN_PASSWORD')).toBe('')
  })

  it('re-encrypts secrets when the keychain asks for it', async () => {
    fs.writeFileSync(
      path.join(dir, 'settings.json'),
      JSON.stringify({ secrets: { GARMIN_PASSWORD: 'old:wp' }, codec: 'secure' }),
    )
    const s = await loaded()
    expect(s.get('GARMIN_PASSWORD')).toBe('pw')
    const raw = JSON.parse(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8'))
    expect(raw.secrets.GARMIN_PASSWORD).toBe('enc:wp')
  })

  it('skips secrets that can no longer be decrypted', async () => {
    fs.writeFileSync(
      path.join(dir, 'settings.json'),
      JSON.stringify({ secrets: { GARMIN_PASSWORD: 'garbage' } }),
    )
    expect((await loaded()).get('GARMIN_PASSWORD')).toBe('')
  })

  it('removes saved values with an empty string and leaves missing keys alone', async () => {
    const s = store()
    await s.save({ AGE: '30', VO2MAX: '50', GARMIN_PASSWORD: 'x' })
    await s.save({ AGE: '', GARMIN_PASSWORD: '' })
    expect(s.get('AGE')).toBe(defaultSettings().AGE)
    expect(s.get('VO2MAX')).toBe('50')
    expect(s.get('GARMIN_PASSWORD')).toBe('')
    expect((await loaded()).get('GARMIN_PASSWORD')).toBe('')
  })

  it('ignores unknown keys and rejects invalid values', async () => {
    const s = store()
    await s.save({ NOPE: 'x' } as never)
    expect(fs.readFileSync(path.join(dir, 'settings.json'), 'utf8')).not.toContain('NOPE')
    await expect(s.save({ AGE: '200' })).rejects.toThrow(/Age/)
    expect(() => s.saveValues({ AGE: '200' })).toThrow(/Age/)
    expect(() => s.saveValues({ GARMIN_PASSWORD: 'x' })).toThrow(/secrets/)
  })
})

describe('validateSettings', () => {
  it('validates every constrained setting', () => {
    expect(validateSettings({})).toEqual([])
    expect(
      validateSettings({
        AGE: 'abc',
        WEIGHT_KG: '5',
        VO2MAX: '500',
        MYWHOOSH_DAYS: '-1',
        DEFAULT_LATITUDE: '91',
        DEFAULT_LONGITUDE: '-181',
        TIMEZONE: 'Nowhere/Land',
        STRAVA_SPORT_TYPE: 'Quidditch',
        GARMIN_DOMAIN: 'garmin.org',
      }),
    ).toHaveLength(9)
  })
})

describe('derived config', () => {
  it('builds the conversion config with safe fallbacks', () => {
    const values = {
      ...defaultSettings(),
      AGE: 'x',
      TIMEZONE: 'Bad/Zone',
      DEFAULT_LATITUDE: '51.5',
    }
    const config = conversionConfig(values)
    expect(config.profile.age).toBe(40)
    expect(config.timeZone).toBe(systemTimezone())
    expect(config.fallbackLatitude).toBe(51.5)
    expect(config.fallbackLongitude).toBe(0)
    expect(stravaSport({ ...defaultSettings(), STRAVA_SPORT_TYPE: 'Run' }).label).toBe('Run')
  })

  it('round-trips the base64 codec', async () => {
    expect(await base64Codec.decrypt(await base64Codec.encrypt('pässwörd'))).toEqual({
      value: 'pässwörd',
    })
    expect(base64Codec.secure).toBe(false)
  })
})

describe('endpoints', () => {
  it('uses defaults and accepts partial JSON overrides', () => {
    expect(resolveEndpoints({})).toEqual(DEFAULT_ENDPOINTS)
    const e = resolveEndpoints({
      TWOGARMIN_ENDPOINTS: '{"strava":"http://localhost:1","bogus":1,"mywhooshApi":""}',
    })
    expect(e.strava).toBe('http://localhost:1')
    expect(e.mywhooshApi).toBe(DEFAULT_ENDPOINTS.mywhooshApi)
    expect(() => resolveEndpoints({ TWOGARMIN_ENDPOINTS: '{' })).toThrow(/not valid JSON/)
  })

  it('builds Garmin host URLs', () => {
    expect(garminUrl(DEFAULT_ENDPOINTS, 'sso', 'garmin.cn')).toBe('https://sso.garmin.cn')
    expect(garminUrl(DEFAULT_ENDPOINTS, 'connectapi', 'garmin.com')).toBe(
      'https://connectapi.garmin.com',
    )
  })
})

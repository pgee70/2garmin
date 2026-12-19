import { describe, expect, it } from 'vitest'
import {
  bump,
  classifyBump,
  compareVersions,
  formatVersion,
  highestVersion,
  nextVersions,
  parseVersion,
  resolveVersion,
  type Version,
} from '../../../scripts/release-version.mjs'

const v = (text: string): Version => {
  const parsed = parseVersion(text)
  if (!parsed) throw new Error(`bad version ${text}`)
  return parsed
}

describe('parseVersion / formatVersion', () => {
  it('parses MAJOR.MINOR.PATCH with an optional v and prerelease', () => {
    expect(v('0.1.0')).toEqual({ major: 0, minor: 1, patch: 0, prerelease: [] })
    expect(v('v1.2.3')).toEqual({ major: 1, minor: 2, patch: 3, prerelease: [] })
    expect(v(' 2.0.0-beta.1 ')).toEqual({ major: 2, minor: 0, patch: 0, prerelease: ['beta', '1'] })
    expect(formatVersion(v('v2.0.0-rc.2'))).toBe('2.0.0-rc.2')
  })

  it('rejects what semver does not allow', () => {
    for (const bad of [
      '1',
      '1.2',
      '1.2.3.4',
      '01.2.3',
      '1.02.3',
      '1.2.3-',
      '1.2.3-01',
      'x.y.z',
      '1.2.3+build',
      '',
    ]) {
      expect(parseVersion(bad), bad).toBeNull()
    }
  })
})

describe('compareVersions', () => {
  it('follows semver precedence', () => {
    const ordered = [
      '1.0.0-alpha',
      '1.0.0-alpha.1',
      '1.0.0-alpha.beta',
      '1.0.0-beta',
      '1.0.0-beta.2',
      '1.0.0-beta.11',
      '1.0.0-rc.1',
      '1.0.0',
      '1.0.1',
      '1.1.0',
      '2.0.0',
      '10.0.0',
    ]
    for (let i = 0; i < ordered.length - 1; i++) {
      expect(
        compareVersions(v(ordered[i]!), v(ordered[i + 1]!)),
        `${ordered[i]} < ${ordered[i + 1]}`,
      ).toBe(-1)
      expect(compareVersions(v(ordered[i + 1]!), v(ordered[i]!))).toBe(1)
    }
    expect(compareVersions(v('1.2.3'), v('v1.2.3'))).toBe(0)
  })
})

describe('bump / nextVersions', () => {
  it('increments the requested part and resets the lower ones', () => {
    expect(nextVersions(v('0.1.0'))).toEqual({ patch: '0.1.1', minor: '0.2.0', major: '1.0.0' })
    expect(nextVersions(v('1.9.9'))).toEqual({ patch: '1.9.10', minor: '1.10.0', major: '2.0.0' })
  })

  it('releases a prerelease like npm does', () => {
    expect(formatVersion(bump(v('1.0.0-beta.1'), 'patch'))).toBe('1.0.0')
    expect(formatVersion(bump(v('1.0.0-beta.1'), 'major'))).toBe('1.0.0')
    expect(formatVersion(bump(v('1.1.0-rc.1'), 'minor'))).toBe('1.1.0')
    expect(formatVersion(bump(v('1.1.0-rc.1'), 'major'))).toBe('2.0.0')
    expect(formatVersion(bump(v('1.1.1-rc.1'), 'minor'))).toBe('1.2.0')
  })
})

describe('highestVersion', () => {
  it('picks the highest valid version from package.json and tags', () => {
    expect(formatVersion(highestVersion(['0.1.0', 'v0.1.0', 'v0.3.0', 'v0.2.9', 'vnext'])!)).toBe(
      '0.3.0',
    )
    expect(highestVersion(['junk'])).toBeNull()
  })
})

describe('classifyBump', () => {
  it('names standard bumps and flags skipped versions', () => {
    const current = v('0.1.0')
    expect(classifyBump(current, v('0.1.1'))).toBe('patch')
    expect(classifyBump(current, v('0.2.0'))).toBe('minor')
    expect(classifyBump(current, v('1.0.0'))).toBe('major')
    expect(classifyBump(current, v('0.1.5'))).toBe('jump')
    expect(classifyBump(current, v('0.5.0'))).toBe('jump')
    expect(classifyBump(current, v('0.2.0-beta.1'))).toBe('prerelease')
  })
})

describe('resolveVersion', () => {
  const current = v('0.1.0')
  const tags = ['v0.1.0', 'v0.2.0']

  it('defaults to the next patch', () => {
    expect(resolveVersion('', current, tags)).toEqual({ ok: true, version: '0.1.1', kind: 'patch' })
    expect(resolveVersion('  ', current, tags)).toMatchObject({ version: '0.1.1' })
  })

  it('accepts bump keywords and explicit versions', () => {
    expect(resolveVersion('MAJOR', current, tags)).toEqual({
      ok: true,
      version: '1.0.0',
      kind: 'major',
    })
    expect(resolveVersion('v0.3.0', current, tags)).toEqual({
      ok: true,
      version: '0.3.0',
      kind: 'jump',
    })
    expect(resolveVersion('1.0.0-rc.1', current, tags)).toMatchObject({
      ok: true,
      kind: 'prerelease',
    })
  })

  it('rejects invalid, older, equal and already tagged versions', () => {
    expect(resolveVersion('0.1', current, tags)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/not a semantic version.*0\.1\.1/),
    })
    expect(resolveVersion('0.0.9', current, tags)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/must be greater than the current 0\.1\.0/),
    })
    expect(resolveVersion('0.1.0', current, tags)).toMatchObject({ ok: false })
    expect(resolveVersion('0.1.0-rc.1', current, tags)).toMatchObject({ ok: false })
    expect(resolveVersion('minor', current, tags)).toEqual({
      ok: false,
      error: 'Tag v0.2.0 already exists.',
    })
  })
})

// Semantic-versioning helpers for scripts/release.mjs (https://semver.org).
// Versions are MAJOR.MINOR.PATCH with an optional -prerelease; a leading "v"
// (as in tags) is accepted. Build metadata (+...) is not supported.

const SEMVER =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?$/

/** @typedef {{ major: number, minor: number, patch: number, prerelease: string[] }} Version */
/** @typedef {'patch' | 'minor' | 'major'} BumpKind */

export const BUMP_KINDS = /** @type {const} */ (['patch', 'minor', 'major'])

/** @param {string} text @returns {Version | null} */
export function parseVersion(text) {
  const m = SEMVER.exec(text.trim())
  if (!m) return null
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split('.') : [],
  }
}

/** @param {Version} v @returns {string} */
export function formatVersion(v) {
  const core = `${v.major}.${v.minor}.${v.patch}`
  return v.prerelease.length ? `${core}-${v.prerelease.join('.')}` : core
}

/** @param {string} a @param {string} b */
function compareIdentifiers(a, b) {
  const an = /^\d+$/.test(a)
  const bn = /^\d+$/.test(b)
  if (an && bn) return Math.sign(Number(a) - Number(b))
  if (an !== bn) return an ? -1 : 1 // numeric identifiers sort first
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * Semver precedence: -1 if a < b, 0 if equal, 1 if a > b.
 * @param {Version} a @param {Version} b @returns {number}
 */
export function compareVersions(a, b) {
  for (const key of /** @type {const} */ (['major', 'minor', 'patch'])) {
    if (a[key] !== b[key]) return Math.sign(a[key] - b[key])
  }
  const pa = a.prerelease
  const pb = b.prerelease
  if (!pa.length || !pb.length) return pa.length === pb.length ? 0 : pa.length ? -1 : 1
  for (let i = 0; i < Math.min(pa.length, pb.length); i++) {
    const c = compareIdentifiers(/** @type {string} */ (pa[i]), /** @type {string} */ (pb[i]))
    if (c) return c
  }
  return Math.sign(pa.length - pb.length)
}

/**
 * The next version of the given kind (npm semantics: bumping a prerelease
 * releases it, e.g. 1.0.0-beta.1 → 1.0.0 for "major" or "patch").
 * @param {Version} v @param {BumpKind} kind @returns {Version}
 */
export function bump(v, kind) {
  const pre = v.prerelease.length > 0
  switch (kind) {
    case 'major':
      return pre && v.minor === 0 && v.patch === 0
        ? { ...v, prerelease: [] }
        : { major: v.major + 1, minor: 0, patch: 0, prerelease: [] }
    case 'minor':
      return pre && v.patch === 0
        ? { ...v, prerelease: [] }
        : { major: v.major, minor: v.minor + 1, patch: 0, prerelease: [] }
    case 'patch':
      return pre ? { ...v, prerelease: [] } : { ...v, patch: v.patch + 1, prerelease: [] }
  }
}

/** @param {Version} v @returns {Record<BumpKind, string>} */
export function nextVersions(v) {
  return {
    patch: formatVersion(bump(v, 'patch')),
    minor: formatVersion(bump(v, 'minor')),
    major: formatVersion(bump(v, 'major')),
  }
}

/**
 * The highest of the given versions/tags; invalid entries are ignored.
 * @param {string[]} candidates @returns {Version | null}
 */
export function highestVersion(candidates) {
  /** @type {Version | null} */
  let best = null
  for (const text of candidates) {
    const v = parseVersion(text)
    if (v && (!best || compareVersions(v, best) > 0)) best = v
  }
  return best
}

/**
 * How `next` relates to `current`: one of the standard bumps, a prerelease,
 * or a "jump" that skips versions (allowed, but worth confirming).
 * @param {Version} current @param {Version} next
 * @returns {BumpKind | 'prerelease' | 'jump'}
 */
export function classifyBump(current, next) {
  const formatted = formatVersion(next)
  for (const kind of BUMP_KINDS) {
    if (formatVersion(bump(current, kind)) === formatted) return kind
  }
  return next.prerelease.length ? 'prerelease' : 'jump'
}

/**
 * Turns the user's answer into the release version. Empty → next patch;
 * "patch" / "minor" / "major" → that bump; otherwise an explicit version that
 * must be valid semver, greater than `current` and not already tagged.
 * @param {string} answer
 * @param {Version} current
 * @param {string[]} existingTags e.g. ['v0.1.0']
 * @returns {{ ok: true, version: string, kind: BumpKind | 'prerelease' | 'jump' } | { ok: false, error: string }}
 */
export function resolveVersion(answer, current, existingTags) {
  const text = answer.trim().toLowerCase()
  /** @type {Version | null} */
  let next
  if (text === '') next = bump(current, 'patch')
  else if (/** @type {readonly string[]} */ (BUMP_KINDS).includes(text))
    next = bump(current, /** @type {BumpKind} */ (text))
  else {
    next = parseVersion(answer)
    if (!next) {
      return {
        ok: false,
        error: `"${answer.trim()}" is not a semantic version — use MAJOR.MINOR.PATCH, e.g. ${formatVersion(bump(current, 'patch'))}.`,
      }
    }
  }
  const version = formatVersion(next)
  if (compareVersions(next, current) <= 0) {
    return {
      ok: false,
      error: `The new version must be greater than the current ${formatVersion(current)}.`,
    }
  }
  if (existingTags.includes(`v${version}`)) {
    return { ok: false, error: `Tag v${version} already exists.` }
  }
  return { ok: true, version, kind: classifyBump(current, next) }
}

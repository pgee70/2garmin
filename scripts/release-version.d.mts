// Types for release-version.mjs (used by its unit tests).

export interface Version {
  major: number
  minor: number
  patch: number
  prerelease: string[]
}
export type BumpKind = 'patch' | 'minor' | 'major'
export type BumpClass = BumpKind | 'prerelease' | 'jump'

export const BUMP_KINDS: readonly BumpKind[]
export function parseVersion(text: string): Version | null
export function formatVersion(v: Version): string
export function compareVersions(a: Version, b: Version): number
export function bump(v: Version, kind: BumpKind): Version
export function nextVersions(v: Version): Record<BumpKind, string>
export function highestVersion(candidates: string[]): Version | null
export function classifyBump(current: Version, next: Version): BumpClass
export function resolveVersion(
  answer: string,
  current: Version,
  existingTags: string[],
): { ok: true; version: string; kind: BumpClass } | { ok: false; error: string }

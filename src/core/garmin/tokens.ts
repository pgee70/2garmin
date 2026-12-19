// Garmin OAuth token storage. The JSON format is compatible with both
// mywhoosh2garmin (garmin/tokens.go) and the Strava exporter, so existing
// sessions can be imported.

import fs from 'node:fs'
import path from 'node:path'
import { writeJson } from '../util'

/** OAuth1 credentials from Garmin SSO; valid for roughly a year. */
export interface OAuth1Token {
  oauth_token: string
  oauth_token_secret: string
  mfa_token?: string
  mfa_expiration_timestamp?: string
  domain?: string
}

/** Short-lived token used for API access. */
export interface OAuth2Token {
  scope: string
  jti: string
  token_type: string
  access_token: string
  refresh_token: string
  expires_in: number
  expires_at: number
  refresh_token_expires_in: number
  refresh_token_expires_at?: number
}

export const OAUTH1_FILE = 'oauth1_token.json'
export const OAUTH2_FILE = 'oauth2_token.json'

/** Expired (with a one minute safety margin). */
export function oauth2Expired(t: OAuth2Token, now = Date.now()): boolean {
  return !t.expires_at || t.expires_at - 60 < Math.floor(now / 1000)
}

export function saveTokens(
  dir: string,
  oauth1: OAuth1Token | null,
  oauth2: OAuth2Token | null,
): void {
  if (oauth1) writeJson(path.join(dir, OAUTH1_FILE), oauth1)
  if (oauth2) writeJson(path.join(dir, OAUTH2_FILE), oauth2)
}

/** Loads both tokens; throws when either is missing or malformed. */
export function loadTokens(dir: string): { oauth1: OAuth1Token; oauth2: OAuth2Token | null } {
  const oauth1 = JSON.parse(fs.readFileSync(path.join(dir, OAUTH1_FILE), 'utf8')) as OAuth1Token
  if (!oauth1.oauth_token || !oauth1.oauth_token_secret)
    throw new Error('cached OAuth1 token is invalid')
  let oauth2: OAuth2Token | null
  try {
    oauth2 = JSON.parse(fs.readFileSync(path.join(dir, OAUTH2_FILE), 'utf8')) as OAuth2Token
    if (!oauth2.access_token) oauth2 = null
  } catch {
    oauth2 = null
  }
  return { oauth1, oauth2 }
}

export function hasTokens(dir: string): boolean {
  return fs.existsSync(path.join(dir, OAUTH1_FILE))
}

export function deleteTokens(dir: string): void {
  for (const file of [OAUTH1_FILE, OAUTH2_FILE]) fs.rmSync(path.join(dir, file), { force: true })
}

// Types shared between the main process, preload bridge and renderer.

export type SourceId = 'mywhoosh' | 'strava'

export const SOURCE_IDS: readonly SourceId[] = ['mywhoosh', 'strava'] as const

/**
 * Independent task slots: each source and the Garmin connection can run one
 * task at a time, concurrently with the others. `import` runs alone.
 */
export type TaskKey = SourceId | 'garmin' | 'import'

export type BusyState = Record<TaskKey, boolean>

export const IDLE: BusyState = { mywhoosh: false, strava: false, garmin: false, import: false }

/**
 * Sync state of an activity relative to Garmin Connect.
 *
 * - `new`           not yet uploaded
 * - `uploaded`      uploaded by this app
 * - `duplicate`     Garmin rejected the upload as a duplicate (it already had it)
 * - `on-garmin`     an activity with the same start time already exists on Garmin
 * - `failed`        the last upload attempt failed (retryable)
 * - `export-failed` the source file could not be downloaded/converted (skipped until retried)
 */
export type SyncStatus = 'new' | 'uploaded' | 'duplicate' | 'on-garmin' | 'failed' | 'export-failed'

export const SYNCED_STATUSES: readonly SyncStatus[] = ['uploaded', 'duplicate', 'on-garmin']

export function isSynced(status: SyncStatus): boolean {
  return SYNCED_STATUSES.includes(status)
}

export interface ActivityItem {
  source: SourceId
  id: string
  name: string
  /** ISO-8601 start time (UTC), or null when unknown. */
  startTime: string | null
  distanceMeters?: number
  durationSeconds?: number
  avgPower?: number
  avgHeartRate?: number
  sport?: string
  status: SyncStatus
  statusDetail?: string
  syncedAt?: string
}

export type LogLevel = 'info' | 'success' | 'warn' | 'error'

export interface LogEntry {
  level: LogLevel
  message: string
  time: string
}

export interface ConnectionStatus {
  connected: boolean
  /** Human readable account label (e.g. email or display name). */
  account?: string
  detail?: string
}

export interface Connections {
  garmin: ConnectionStatus
  mywhoosh: ConnectionStatus
  strava: ConnectionStatus
}

export interface Progress {
  source: SourceId
  done: number
  total: number
  current?: string
  running: boolean
}

/** All user-configurable settings. Values are strings, as in a .env file. */
export const SETTING_KEYS = [
  'GARMIN_EMAIL',
  'GARMIN_PASSWORD',
  'GARMIN_DOMAIN',
  'MYWHOOSH_EMAIL',
  'MYWHOOSH_PASSWORD',
  'MYWHOOSH_DAYS',
  'STRAVA_SPORT_TYPE',
  'AGE',
  'WEIGHT_KG',
  'VO2MAX',
  'TIMEZONE',
  'DEFAULT_LATITUDE',
  'DEFAULT_LONGITUDE',
] as const

export type SettingKey = (typeof SETTING_KEYS)[number]

export const SECRET_KEYS: readonly SettingKey[] = ['GARMIN_PASSWORD', 'MYWHOOSH_PASSWORD']

export type SettingsValues = Partial<Record<SettingKey, string>>

export type SettingOrigin = 'app' | 'default'

export interface SettingView {
  key: SettingKey
  /** Effective value. Secrets are never sent to the renderer; see `hasValue`. */
  value: string
  hasValue: boolean
  origin: SettingOrigin
  secret: boolean
}

export interface SportOption {
  value: string
  label: string
}

export interface AppInfo {
  version: string
  dataDir: string
  packaged: boolean
  platform: string
  sportTypes: SportOption[]
  defaultTimezone: string
}

export interface PromptRequest {
  id: number
  title: string
  message: string
  kind: 'text' | 'password' | 'code' | 'confirm'
  placeholder?: string
}

export interface MigrationSummary {
  garminTokens: boolean
  mywhooshSession: boolean
  mywhooshSynced: number
  stravaCookie: boolean
  stravaActivities: number
  stravaUploaded: number
  stravaFailed: number
  stravaFiles: number
  messages: string[]
}

export interface Result<T = void> {
  ok: boolean
  value?: T
  error?: string
}

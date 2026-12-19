// Per-source persistent state: the cached activity listing and the sync
// ledger (which activities are already on Garmin).

import fs from 'node:fs'
import path from 'node:path'
import type { ActivityItem, SourceId, SyncStatus } from '../../shared/types'
import { readJson, writeJson } from '../util'

export interface StoredActivity {
  id: string
  name: string
  startTime: string | null
  distanceMeters?: number
  durationSeconds?: number
  avgPower?: number
  avgHeartRate?: number
  sport?: string
  /** MyWhoosh: the file id used to download the FIT file. */
  fileId?: string
  /** Imported id without listing metadata yet. */
  placeholder?: boolean
}

export interface LedgerEntry {
  status: Exclude<SyncStatus, 'new'>
  at: string
  detail?: string
  garminActivityId?: number
}

export interface DataPaths {
  root: string
  settings: string
  garmin: string
  source(source: SourceId): string
  mywhooshSession: string
  stravaCookie: string
  stravaFiles: string
}

export function dataPaths(root: string): DataPaths {
  return {
    root,
    settings: path.join(root, 'settings.json'),
    garmin: path.join(root, 'garmin'),
    source: source => path.join(root, source),
    mywhooshSession: path.join(root, 'mywhoosh', 'session.json'),
    stravaCookie: path.join(root, 'strava', 'cookie.txt'),
    stravaFiles: path.join(root, 'strava', 'files'),
  }
}

const byStartDesc = (
  a: { startTime: string | null; id: string },
  b: { startTime: string | null; id: string },
) => {
  if (a.startTime && b.startTime) return b.startTime.localeCompare(a.startTime)
  if (a.startTime) return -1
  if (b.startTime) return 1
  // ids of placeholders are numeric for Strava: newer ids are larger
  return b.id.localeCompare(a.id, undefined, { numeric: true })
}

export class SourceStore {
  private activitiesCache: Map<string, StoredActivity> | null = null
  private ledgerCache: Record<string, LedgerEntry> | null = null

  constructor(
    readonly source: SourceId,
    private readonly dir: string,
  ) {}

  private get activitiesFile() {
    return path.join(this.dir, 'activities.json')
  }

  private get ledgerFile() {
    return path.join(this.dir, 'ledger.json')
  }

  private loadActivities(): Map<string, StoredActivity> {
    if (!this.activitiesCache) {
      const list = readJson<StoredActivity[]>(this.activitiesFile, [])
      this.activitiesCache = new Map(list.map(a => [a.id, a]))
    }
    return this.activitiesCache
  }

  activities(): StoredActivity[] {
    return [...this.loadActivities().values()].sort(byStartDesc)
  }

  get(id: string): StoredActivity | undefined {
    return this.loadActivities().get(id)
  }

  has(id: string): boolean {
    return this.loadActivities().has(id)
  }

  /** Inserts or updates activities; real metadata replaces placeholders. */
  upsert(items: StoredActivity[]): void {
    const map = this.loadActivities()
    for (const item of items) {
      const existing = map.get(item.id)
      if (existing && item.placeholder && !existing.placeholder) continue
      const merged: StoredActivity = { ...(existing ?? {}), ...item }
      if (!item.placeholder) delete merged.placeholder
      map.set(item.id, merged)
    }
    writeJson(this.activitiesFile, [...map.values()].sort(byStartDesc))
  }

  ledger(): Record<string, LedgerEntry> {
    if (!this.ledgerCache)
      this.ledgerCache = readJson<Record<string, LedgerEntry>>(this.ledgerFile, {})
    return this.ledgerCache
  }

  entry(id: string): LedgerEntry | undefined {
    return this.ledger()[id]
  }

  setEntry(id: string, entry: LedgerEntry): void {
    this.ledger()[id] = entry
    writeJson(this.ledgerFile, this.ledger())
  }

  setEntries(entries: Record<string, LedgerEntry>, overwrite = false): number {
    const ledger = this.ledger()
    let count = 0
    for (const [id, entry] of Object.entries(entries)) {
      if (!overwrite && ledger[id]) continue
      ledger[id] = entry
      count++
    }
    if (count) writeJson(this.ledgerFile, ledger)
    return count
  }

  clearEntries(ids: string[]): void {
    const ledger = this.ledger()
    for (const id of ids) delete ledger[id]
    writeJson(this.ledgerFile, ledger)
  }

  item(activity: StoredActivity): ActivityItem {
    const entry = this.entry(activity.id)
    const item: ActivityItem = {
      source: this.source,
      id: activity.id,
      name: activity.name,
      startTime: activity.startTime,
      status: entry?.status ?? 'new',
    }
    if (activity.distanceMeters !== undefined) item.distanceMeters = activity.distanceMeters
    if (activity.durationSeconds !== undefined) item.durationSeconds = activity.durationSeconds
    if (activity.avgPower !== undefined) item.avgPower = activity.avgPower
    if (activity.avgHeartRate !== undefined) item.avgHeartRate = activity.avgHeartRate
    if (activity.sport) item.sport = activity.sport
    if (entry?.detail) item.statusDetail = entry.detail
    if (entry?.at) item.syncedAt = entry.at
    return item
  }

  items(): ActivityItem[] {
    return this.activities().map(a => this.item(a))
  }

  /** Drops the in-memory copy so the next read comes from disk. */
  invalidate(): void {
    this.activitiesCache = null
    this.ledgerCache = null
  }

  /** Removes all cached state for this source (used when disconnecting is not enough). */
  reset(): void {
    this.activitiesCache = null
    this.ledgerCache = null
    fs.rmSync(this.activitiesFile, { force: true })
    fs.rmSync(this.ledgerFile, { force: true })
  }
}

import type { ActivityItem, SyncStatus } from '../shared/types'

export function formatDate(iso: string | null, locale?: string): string {
  if (!iso) return '—'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return '—'
  return date.toLocaleString(locale, {
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export function formatDuration(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) return '—'
  const total = Math.round(seconds)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`
}

export function formatDistance(meters: number | undefined): string {
  if (meters === undefined || !Number.isFinite(meters) || meters <= 0) return '—'
  return meters >= 1000
    ? `${(meters / 1000).toFixed(meters >= 100_000 ? 0 : 1)} km`
    : `${Math.round(meters)} m`
}

export function formatNumber(value: number | undefined, unit: string): string {
  if (value === undefined || !Number.isFinite(value) || value <= 0) return '—'
  return `${Math.round(value)} ${unit}`
}

export const STATUS_LABELS: Record<SyncStatus, string> = {
  new: 'Not synced',
  uploaded: 'Uploaded',
  duplicate: 'On Garmin',
  'on-garmin': 'On Garmin',
  failed: 'Failed',
  'export-failed': 'Export failed',
}

export type StatusFilter = 'all' | 'pending' | 'synced' | 'failed'

export function matchesFilter(item: ActivityItem, filter: StatusFilter): boolean {
  switch (filter) {
    case 'pending':
      return item.status === 'new' || item.status === 'failed'
    case 'synced':
      return (
        item.status === 'uploaded' || item.status === 'duplicate' || item.status === 'on-garmin'
      )
    case 'failed':
      return item.status === 'failed' || item.status === 'export-failed'
    default:
      return true
  }
}

export function countByFilter(items: ActivityItem[]): Record<StatusFilter, number> {
  const counts: Record<StatusFilter, number> = {
    all: items.length,
    pending: 0,
    synced: 0,
    failed: 0,
  }
  for (const item of items) {
    for (const f of ['pending', 'synced', 'failed'] as const)
      if (matchesFilter(item, f)) counts[f]++
  }
  return counts
}

/** Activities that "Upload all" would send (new or previously failed uploads). */
export function uploadable(items: ActivityItem[]): ActivityItem[] {
  return items.filter(i => i.status === 'new' || i.status === 'failed')
}

export function formatTime(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString(undefined, { hour12: false })
}

export function plural(
  count: number,
  word: string,
  pluralWord = word.endsWith('y') ? `${word.slice(0, -1)}ies` : `${word}s`,
): string {
  return `${count} ${count === 1 ? word : pluralWord}`
}

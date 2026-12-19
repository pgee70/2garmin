import type { ActivityItem, SourceId } from '../../shared/types'
import { SOURCES, type App } from '../app'
import { cachedImg, h, icon } from '../dom'
import {
  countByFilter,
  formatDate,
  formatDistance,
  formatDuration,
  formatNumber,
  matchesFilter,
  STATUS_LABELS,
  uploadable,
  type StatusFilter,
} from '../format'

const DAY_OPTIONS: [string, string][] = [
  ['7', 'Last 7 days'],
  ['10', 'Last 10 days'],
  ['30', 'Last 30 days'],
  ['90', 'Last 90 days'],
  ['365', 'Last year'],
  ['0', 'All time'],
]

const FILTERS: [StatusFilter, string][] = [
  ['all', 'All'],
  ['pending', 'Not synced'],
  ['synced', 'On Garmin'],
  ['failed', 'Failed'],
]

export function renderSource(app: App, source: SourceId): HTMLElement {
  const meta = SOURCES[source]
  const busy = app.isBusy(source)
  const progress = app.state.progress[source]
  const connection = app.state.connections[source]
  const items = app.state.activities[source]
  const filter = app.state.filter[source]
  const selected = app.state.selected[source]
  const visible = items.filter(i => matchesFilter(i, filter))
  const shown = visible.slice(0, app.state.limit[source])
  const counts = countByFilter(items)
  const pending = uploadable(items)
  const selectedUploadable = items.filter(
    i => selected.has(i.id) && (i.status === 'new' || i.status === 'failed'),
  )

  const upload = async (ids: string[]) => {
    const result = await app.run(() => app.api.invoke('sync:upload', source, ids))
    if (result.ok) selected.clear()
    await app.loadActivities(source)
  }

  const refresh = async (full = false) => {
    await app.run(() => app.api.invoke('source:refresh', source, full))
    await app.loadActivities(source)
  }

  return h(
    'div',
    { class: `source-view ${source}`, 'data-testid': `source-view-${source}` },
    h(
      'header',
      { class: 'source-header' },
      h(
        'span',
        { class: `badge-tile large ${source}` },
        cachedImg(`source-${source}`, { src: meta.logo, alt: `${meta.name} logo` }),
      ),
      h(
        'div',
        { class: 'source-title' },
        h('h1', null, meta.name),
        h(
          'p',
          { class: 'muted' },
          connection.connected
            ? `Connected${connection.account ? ` as ${connection.account}` : ''}`
            : 'Not connected',
        ),
      ),
      h(
        'div',
        { class: 'source-header-actions' },
        connection.connected
          ? h(
              'button',
              {
                class: 'btn ghost',
                disabled: busy,
                onClick: () => app.run(() => app.api.invoke('source:disconnect', source)),
                'data-testid': 'source-disconnect',
              },
              icon('unlink', 16),
              'Disconnect',
            )
          : h(
              'button',
              {
                class: 'btn primary',
                disabled: busy,
                onClick: () =>
                  app.run(
                    () => app.api.invoke('source:connect', source),
                    `Connected to ${meta.name}.`,
                  ),
                'data-testid': 'source-connect',
              },
              icon('link', 16),
              `Connect ${meta.name}`,
            ),
      ),
    ),

    h(
      'div',
      { class: 'toolbar' },
      h(
        'div',
        { class: 'toolbar-group' },
        source === 'mywhoosh' ? daysSelect(app) : sportSelect(app),
        h(
          'button',
          { class: 'btn', disabled: busy, onClick: () => refresh(false), 'data-testid': 'refresh' },
          icon('refresh', 16),
          source === 'strava' ? 'Fetch new' : 'Refresh',
        ),
        source === 'strava'
          ? h(
              'button',
              {
                class: 'btn ghost',
                disabled: busy,
                title: 'Re-read your whole Strava activity list (slower)',
                onClick: () => refresh(true),
              },
              'Full rescan',
            )
          : null,
      ),
      h(
        'div',
        { class: 'toolbar-group' },
        selectedUploadable.length
          ? h(
              'button',
              {
                class: 'btn',
                disabled: busy,
                onClick: () => upload(selectedUploadable.map(i => i.id)),
                'data-testid': 'upload-selected',
              },
              icon('upload', 16),
              `Upload selected (${selectedUploadable.length})`,
            )
          : null,
        h(
          'button',
          {
            class: 'btn primary',
            disabled: busy || pending.length === 0,
            onClick: () => upload(pending.map(i => i.id)),
            'data-testid': 'upload-all',
          },
          icon('upload', 16),
          pending.length ? `Upload all new (${pending.length})` : 'All synced',
        ),
      ),
    ),

    progress && progress.running
      ? h(
          'div',
          { class: 'progress', 'data-testid': 'progress' },
          h(
            'div',
            { class: 'progress-text' },
            h(
              'span',
              null,
              `Uploading ${progress.done + 1} of ${progress.total}`,
              progress.current ? ` — ${progress.current}` : '',
            ),
            h(
              'button',
              {
                class: 'btn ghost small cancel',
                onClick: () => app.api.invoke('sync:cancel', source),
                'data-testid': 'cancel',
              },
              icon('x', 14),
              'Cancel',
            ),
          ),
          h(
            'div',
            { class: 'progress-bar' },
            h('div', {
              class: 'progress-fill',
              style: `width: ${Math.round((progress.done / Math.max(1, progress.total)) * 100)}%`,
            }),
          ),
        )
      : busy
        ? h(
            'div',
            { class: 'progress indeterminate' },
            h(
              'div',
              { class: 'progress-text' },
              h('span', null, 'Working…'),
              h(
                'button',
                {
                  class: 'btn ghost small cancel',
                  onClick: () => app.api.invoke('sync:cancel', source),
                  'data-testid': 'cancel-busy',
                },
                icon('x', 14),
                'Cancel',
              ),
            ),
            h('div', { class: 'progress-bar' }, h('div', { class: 'progress-fill' })),
          )
        : null,

    h(
      'div',
      { class: 'filters', role: 'tablist' },
      FILTERS.map(([value, label]) =>
        h(
          'button',
          {
            class: `chip${filter === value ? ' active' : ''}`,
            role: 'tab',
            'aria-selected': filter === value ? 'true' : 'false',
            onClick: () => {
              app.state.filter[source] = value
              app.render()
            },
            'data-testid': `filter-${value}`,
          },
          label,
          h('span', { class: 'chip-count' }, String(counts[value])),
        ),
      ),
    ),

    items.length === 0
      ? emptyState(app, source)
      : h(
          'div',
          { class: 'table-wrap' },
          h(
            'table',
            { class: 'activities', 'data-testid': 'activities' },
            h(
              'thead',
              null,
              h(
                'tr',
                null,
                h(
                  'th',
                  { class: 'check' },
                  h('input', {
                    type: 'checkbox',
                    'aria-label': 'Select all',
                    checked: shown.length > 0 && shown.every(i => selected.has(i.id)),
                    onChange: (e: Event) => {
                      const on = (e.target as HTMLInputElement).checked
                      for (const i of shown) {
                        if (on) selected.add(i.id)
                        else selected.delete(i.id)
                      }
                      app.render()
                    },
                  }),
                ),
                h('th', null, 'Date'),
                h('th', null, 'Name'),
                h('th', { class: 'num' }, 'Distance'),
                h('th', { class: 'num' }, 'Duration'),
                h('th', { class: 'num' }, 'Power'),
                h('th', { class: 'num' }, 'HR'),
                h('th', null, 'Status'),
                h('th', { class: 'actions' }, ''),
              ),
            ),
            h(
              'tbody',
              null,
              shown.map(item => row(app, item, busy, upload)),
            ),
          ),
          visible.length > shown.length
            ? h(
                'button',
                { class: 'btn ghost more', onClick: () => app.showMore(source) },
                `Show more (${visible.length - shown.length} hidden)`,
              )
            : null,
          visible.length === 0
            ? h('p', { class: 'muted center' }, 'No activities match this filter.')
            : null,
        ),
  )
}

function row(
  app: App,
  item: ActivityItem,
  busy: boolean,
  upload: (ids: string[]) => Promise<void>,
): HTMLElement {
  const selected = app.state.selected[item.source]
  const canUpload = item.status === 'new' || item.status === 'failed'
  return h(
    'tr',
    { class: `status-${item.status}`, 'data-id': item.id },
    h(
      'td',
      { class: 'check' },
      h('input', {
        type: 'checkbox',
        'aria-label': `Select ${item.name}`,
        checked: selected.has(item.id),
        onChange: (e: Event) => {
          if ((e.target as HTMLInputElement).checked) selected.add(item.id)
          else selected.delete(item.id)
          app.render()
        },
      }),
    ),
    h('td', { class: 'date' }, formatDate(item.startTime)),
    h(
      'td',
      { class: 'name' },
      h('span', null, item.name),
      item.sport ? h('small', null, item.sport) : null,
    ),
    h('td', { class: 'num' }, formatDistance(item.distanceMeters)),
    h('td', { class: 'num' }, formatDuration(item.durationSeconds)),
    h('td', { class: 'num' }, formatNumber(item.avgPower, 'W')),
    h('td', { class: 'num' }, formatNumber(item.avgHeartRate, 'bpm')),
    h(
      'td',
      null,
      h(
        'span',
        {
          class: `pill status ${item.status}`,
          title: item.statusDetail ?? '',
          'data-testid': `status-${item.id}`,
        },
        STATUS_LABELS[item.status],
      ),
    ),
    h(
      'td',
      { class: 'actions' },
      canUpload
        ? h(
            'button',
            {
              class: 'btn small',
              disabled: busy,
              onClick: () => upload([item.id]),
              'data-testid': `upload-${item.id}`,
            },
            icon('upload', 14),
            item.status === 'failed' ? 'Retry' : 'Upload',
          )
        : h(
            'button',
            {
              class: 'btn ghost small',
              disabled: busy,
              title: 'Forget the sync state so this activity can be uploaded again',
              onClick: async () => {
                await app.run(() => app.api.invoke('sync:reset', item.source, [item.id]))
                await app.loadActivities(item.source)
              },
            },
            'Reset',
          ),
    ),
  )
}

function emptyState(app: App, source: SourceId): HTMLElement {
  const meta = SOURCES[source]
  const connected = app.state.connections[source].connected
  return h(
    'div',
    { class: 'empty' },
    h(
      'span',
      { class: `badge-tile large ${source}` },
      cachedImg(`empty-${source}`, { src: meta.logo, alt: '' }),
    ),
    h('h2', null, connected ? 'No activities yet' : `Connect your ${meta.name} account`),
    h(
      'p',
      { class: 'muted' },
      connected
        ? source === 'strava'
          ? 'Choose the sport type and click “Fetch new” to list your Strava activities.'
          : 'Click “Refresh” to list your recent MyWhoosh rides.'
        : source === 'strava'
          ? 'A Strava window opens so you can log in normally; 2Garmin only keeps the session cookie.'
          : 'Sign in with your MyWhoosh email and password. Only the session token is kept.',
    ),
    h(
      'button',
      {
        class: 'btn primary',
        disabled: app.isBusy(source),
        onClick: async () => {
          if (!connected) {
            const r = await app.run(() => app.api.invoke('source:connect', source))
            if (!r.ok) return
          }
          await app.run(() => app.api.invoke('source:refresh', source, false))
          await app.loadActivities(source)
        },
        'data-testid': 'empty-action',
      },
      connected ? 'Fetch activities' : `Connect ${meta.name}`,
    ),
  )
}

function settingSelect(
  app: App,
  key: 'MYWHOOSH_DAYS' | 'STRAVA_SPORT_TYPE',
  options: [string, string][],
  current: string,
  label: string,
) {
  return h(
    'label',
    { class: 'select' },
    h('span', { class: 'sr-only' }, label),
    h(
      'select',
      {
        'aria-label': label,
        'data-testid': key,
        disabled: app.isBusy(key === 'MYWHOOSH_DAYS' ? 'mywhoosh' : 'strava'),
        onChange: async (e: Event) => {
          const value = (e.target as HTMLSelectElement).value
          await app.run(() => app.api.invoke('settings:save', { [key]: value }))
          app.settingsCache = null
          await app.refreshSettings()
        },
      },
      options.map(([value, text]) => h('option', { value, selected: value === current }, text)),
    ),
  )
}

function daysSelect(app: App): HTMLElement {
  const current = app.setting('MYWHOOSH_DAYS') || '30'
  const options = DAY_OPTIONS.some(([v]) => v === current)
    ? DAY_OPTIONS
    : [...DAY_OPTIONS, [current, `Last ${current} days`] as [string, string]]
  return settingSelect(app, 'MYWHOOSH_DAYS', options, current, 'Period')
}

function sportSelect(app: App): HTMLElement {
  const sports = app.state.info?.sportTypes ?? []
  return settingSelect(
    app,
    'STRAVA_SPORT_TYPE',
    sports.map(s => [s.value, s.label]),
    app.setting('STRAVA_SPORT_TYPE') || 'Rowing',
    'Sport type',
  )
}

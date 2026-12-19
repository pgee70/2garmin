import type { SourceId } from '../../shared/types'
import { SOURCES, type App } from '../app'
import { cachedImg, h, icon } from '../dom'
import { countByFilter, plural } from '../format'

export function renderHome(app: App): HTMLElement {
  const { connections } = app.state
  const hasAnything = app.state.activities.mywhoosh.length + app.state.activities.strava.length > 0

  return h(
    'div',
    { class: 'home' },
    h(
      'section',
      { class: 'hero' },
      h('h1', null, 'Your activities, in Garmin Connect.'),
      h(
        'p',
        null,
        'Pick a source, fetch your activities and send them to Garmin Connect — fixed up so Garmin computes Training Effect, VO2max and training load.',
      ),
    ),
    h(
      'section',
      {
        class: `garmin-card ${connections.garmin.connected ? 'on' : 'off'}`,
        'data-testid': 'garmin-card',
      },
      h('div', { class: 'garmin-mark' }, h('span', { class: 'dot' })),
      h(
        'div',
        { class: 'garmin-text' },
        h('strong', null, 'Garmin Connect'),
        h(
          'span',
          null,
          connections.garmin.connected
            ? `Connected${connections.garmin.account ? ` as ${connections.garmin.account}` : ''}. Uploads go to this account.`
            : 'Not connected. You will be asked to sign in (including the emailed security code) before the first upload.',
        ),
      ),
      connections.garmin.connected
        ? null
        : h(
            'button',
            {
              class: 'btn primary',
              disabled: app.state.busy.garmin,
              onClick: () => app.connectGarmin(),
              'data-testid': 'garmin-connect',
            },
            icon('link', 16),
            'Connect',
          ),
    ),
    h(
      'section',
      { class: 'source-grid' },
      (['mywhoosh', 'strava'] as SourceId[]).map(source => sourceCard(app, source)),
    ),
    hasAnything
      ? null
      : h(
          'section',
          { class: 'tip' },
          icon('import', 18),
          h(
            'span',
            null,
            'Used MyWhoosh2Garmin or the Strava Garmin Exporter before? ',
            h(
              'button',
              { class: 'link', onClick: () => app.navigate('settings') },
              'Import their data',
            ),
            ' so nothing is uploaded twice.',
          ),
        ),
  )
}

function sourceCard(app: App, source: SourceId): HTMLElement {
  const meta = SOURCES[source]
  const connection = app.state.connections[source]
  const items = app.state.activities[source]
  const counts = countByFilter(items)

  return h(
    'article',
    { class: `source-card ${source}`, 'data-testid': `source-card-${source}` },
    h(
      'button',
      {
        class: 'source-card-main',
        onClick: () => app.navigate(source),
        'aria-label': `Open ${meta.name}`,
      },
      h(
        'span',
        { class: `badge-tile ${source}` },
        cachedImg(`card-${source}`, { src: meta.logo, alt: `${meta.name} logo` }),
      ),
      h(
        'span',
        { class: 'source-card-title' },
        h('strong', null, meta.name),
        h('small', null, meta.tagline),
      ),
      h(
        'span',
        { class: `pill ${connection.connected ? 'ok' : 'muted'}` },
        connection.connected ? 'Connected' : 'Not connected',
      ),
    ),
    h('p', { class: 'source-card-desc' }, meta.description),
    h(
      'div',
      { class: 'stats' },
      stat(counts.all, 'activities'),
      stat(counts.pending, 'to sync', counts.pending ? 'accent' : ''),
      stat(counts.synced, 'on Garmin'),
      counts.failed ? stat(counts.failed, 'failed', 'danger') : null,
    ),
    h(
      'div',
      { class: 'card-actions' },
      h(
        'button',
        {
          class: 'btn primary',
          onClick: () => app.navigate(source),
          'data-testid': `open-${source}`,
        },
        items.length ? `Open ${meta.name}` : `Get started`,
      ),
      items.length
        ? h(
            'span',
            { class: 'muted small' },
            counts.pending
              ? `${plural(counts.pending, 'activity')} waiting`
              : 'Everything is on Garmin',
          )
        : null,
    ),
  )
}

function stat(value: number, label: string, tone = ''): HTMLElement {
  return h(
    'div',
    { class: `stat ${tone}` },
    h('strong', null, String(value)),
    h('span', null, label),
  )
}

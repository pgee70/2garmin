// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../../../src/renderer/app'
import { IDLE } from '../../../src/shared/types'
import { activity, FakeApi, flush } from './fake-api'

let api: FakeApi
let root: HTMLElement
let app: App

const $ = (selector: string) => root.querySelector<HTMLElement>(selector)
const byTestId = (id: string) => $(`[data-testid="${id}"]`)

async function start() {
  app = new App(root, api)
  await app.start()
  await flush()
}

beforeEach(() => {
  document.body.innerHTML = '<div id="app"></div>'
  root = document.getElementById('app')!
  api = new FakeApi()
})

describe('App shell', () => {
  it('renders the dashboard with both sources and the Garmin state', async () => {
    api.activities.mywhoosh = [
      activity(),
      activity({ id: 'a2', status: 'uploaded' }),
      activity({ id: 'a3', status: 'failed' }),
    ]
    await start()
    expect(byTestId('source-card-mywhoosh')!.textContent).toContain('MyWhoosh')
    expect(byTestId('source-card-mywhoosh')!.textContent).toContain('Connected')
    expect(byTestId('source-card-mywhoosh')!.textContent).toContain('2 activities waiting')
    expect(byTestId('source-card-strava')!.textContent).toContain('Not connected')
    expect(byTestId('garmin-chip')!.textContent).toContain('Connect Garmin')
    expect($('.log-list')!.textContent).toContain('hello')
  })

  it('navigates between views', async () => {
    await start()
    byTestId('tab-strava')!.click()
    await flush()
    expect(byTestId('source-view-strava')).not.toBeNull()
    byTestId('tab-settings')!.click()
    await flush()
    expect(byTestId('settings-form')).not.toBeNull()
    byTestId('tab-home')!.click()
    await flush()
    expect(byTestId('source-card-strava')).not.toBeNull()
  })

  it('reacts to pushed events', async () => {
    api.activities.mywhoosh = [activity()]
    await start()
    app.navigate('mywhoosh')
    api.emit('activity-updated', activity({ status: 'uploaded' }))
    api.emit('activity-updated', activity({ id: 'new-one', name: 'Fresh' }))
    api.emit('connections-changed', {
      garmin: { connected: true, account: 'Pat' },
      mywhoosh: { connected: true },
      strava: { connected: true },
    })
    api.emit('busy', { ...IDLE, mywhoosh: true })
    api.emit('progress', { source: 'mywhoosh', done: 1, total: 4, current: 'Ride', running: true })
    await flush()
    expect(byTestId('status-a1')!.textContent).toBe('Uploaded')
    expect(root.textContent).toContain('Fresh')
    expect(byTestId('garmin-chip')!.textContent).toContain('Pat')
    expect(byTestId('progress')!.textContent).toContain('Uploading 2 of 4 — Ride')
    byTestId('cancel')!.click()
    expect(api.callsTo('sync:cancel').at(-1)!.args).toEqual(['mywhoosh'])
    api.emit('busy', IDLE)
    await flush()
    expect(byTestId('progress')).toBeNull()
  })

  it('keeps one source usable while the other is busy', async () => {
    api.activities.mywhoosh = [activity()]
    await start()
    app.navigate('mywhoosh')
    api.emit('busy', { ...IDLE, strava: true })
    api.emit('progress', { source: 'strava', done: 3, total: 9, running: true })
    await flush()
    // MyWhoosh is idle: no progress bar, uploads enabled
    expect(byTestId('progress')).toBeNull()
    expect(byTestId('cancel-busy')).toBeNull()
    expect((byTestId('upload-a1') as HTMLButtonElement).disabled).toBe(false)
    expect((byTestId('upload-all') as HTMLButtonElement).disabled).toBe(false)
    expect($('.spinner')).not.toBeNull()
    // Strava shows its own progress and cancels only itself
    app.navigate('strava')
    expect(byTestId('progress')!.textContent).toContain('Uploading 4 of 9')
    byTestId('cancel')!.click()
    expect(api.callsTo('sync:cancel').at(-1)!.args).toEqual(['strava'])
    // an import blocks every source
    api.emit('busy', { ...IDLE, import: true })
    app.navigate('mywhoosh')
    await flush()
    expect((byTestId('upload-all') as HTMLButtonElement).disabled).toBe(true)
  })

  it('counts unread errors until the log is opened', async () => {
    await start()
    api.emit('log', { level: 'error', message: 'boom', time: new Date().toISOString() })
    await flush()
    expect($('.badge-count')!.textContent).toBe('1')
    byTestId('log-toggle')!.click()
    await flush()
    expect($('.badge-count')).toBeNull()
    expect(root.classList.contains('log-open')).toBe(true)
  })

  it('answers prompts and supports cancel via Escape', async () => {
    await start()
    api.emit('prompt', {
      id: 1,
      title: 'Garmin',
      message: 'Code?',
      kind: 'code',
      placeholder: '123456',
    })
    const input = byTestId('prompt-input') as HTMLInputElement
    expect(input.getAttribute('inputmode')).toBe('numeric')
    input.value = '999111'
    ;($('form.modal') as HTMLFormElement).requestSubmit()
    expect(api.callsTo('prompt:respond').at(-1)!.args).toEqual([1, '999111'])
    expect(byTestId('prompt-input')).toBeNull()

    api.emit('prompt', { id: 2, title: 'Pw', message: 'Password?', kind: 'password' })
    $('.modal-overlay')!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
    )
    expect(api.callsTo('prompt:respond').at(-1)!.args).toEqual([2, null])

    api.emit('prompt', { id: 3, title: 'Sure?', message: 'Confirm', kind: 'confirm' })
    expect(byTestId('prompt-input')).toBeNull()
    byTestId('prompt-cancel')!.click()
    expect(api.callsTo('prompt:respond').at(-1)!.args).toEqual([3, null])
  })

  it('shows toasts for failed operations', async () => {
    await start()
    vi.useFakeTimers({ toFake: ['setTimeout'] })
    await app.run(async () => ({ ok: false, error: 'Nope' }))
    await app.run(async () => ({ ok: false, error: 'Cancelled.' }))
    await app.run(async () => {
      throw new Error('Thrown')
    })
    await app.run(async () => ({ ok: true }), 'Yay')
    const toasts = [...root.querySelectorAll('.toast')].map(t => t.textContent)
    expect(toasts).toEqual(['Nope', 'Thrown', 'Yay'])
    vi.advanceTimersByTime(9000)
    expect(root.querySelectorAll('.toast')).toHaveLength(0)
    vi.useRealTimers()
  })
})

describe('Source view', () => {
  beforeEach(() => {
    api.activities.mywhoosh = [
      activity({ id: 'a1', name: 'One' }),
      activity({ id: 'a2', name: 'Two', status: 'failed', statusDetail: 'HTTP 500' }),
      activity({ id: 'a3', name: 'Three', status: 'uploaded' }),
    ]
  })

  it('lists activities and uploads one, all or a selection', async () => {
    await start()
    app.navigate('mywhoosh')
    expect(root.querySelectorAll('tbody tr')).toHaveLength(3)
    expect(byTestId('upload-all')!.textContent).toContain('Upload all new (2)')
    expect(byTestId('status-a2')!.getAttribute('title')).toBe('HTTP 500')
    expect(byTestId('upload-a2')!.textContent).toContain('Retry')

    byTestId('upload-a1')!.click()
    await flush()
    expect(api.callsTo('sync:upload').at(-1)!.args).toEqual(['mywhoosh', ['a1']])

    byTestId('upload-all')!.click()
    await flush()
    expect(api.callsTo('sync:upload').at(-1)!.args).toEqual(['mywhoosh', ['a1', 'a2']])

    const box = root.querySelector<HTMLInputElement>('tr[data-id="a2"] input[type=checkbox]')!
    box.checked = true
    box.dispatchEvent(new Event('change'))
    await flush()
    byTestId('upload-selected')!.click()
    await flush()
    expect(api.callsTo('sync:upload').at(-1)!.args).toEqual(['mywhoosh', ['a2']])
  })

  it('selects all visible rows and resets synced ones', async () => {
    await start()
    app.navigate('mywhoosh')
    const all = root.querySelector<HTMLInputElement>('thead input[type=checkbox]')!
    all.checked = true
    all.dispatchEvent(new Event('change'))
    await flush()
    expect(app.state.selected.mywhoosh.size).toBe(3)
    expect(byTestId('upload-selected')!.textContent).toContain('(2)')
    root.querySelector<HTMLButtonElement>('tr[data-id="a3"] td.actions button')!.click()
    await flush()
    expect(api.callsTo('sync:reset').at(-1)!.args).toEqual(['mywhoosh', ['a3']])
  })

  it('filters by status', async () => {
    await start()
    app.navigate('mywhoosh')
    byTestId('filter-synced')!.click()
    await flush()
    expect(root.querySelectorAll('tbody tr')).toHaveLength(1)
    byTestId('filter-failed')!.click()
    await flush()
    expect(root.querySelectorAll('tbody tr')).toHaveLength(1)
    byTestId('filter-pending')!.click()
    await flush()
    expect(root.querySelectorAll('tbody tr')).toHaveLength(2)
  })

  it('pages long lists', async () => {
    api.activities.strava = Array.from({ length: 450 }, (_, i) =>
      activity({ source: 'strava', id: String(i) }),
    )
    await start()
    app.navigate('strava')
    expect(root.querySelectorAll('tbody tr')).toHaveLength(200)
    root.querySelector<HTMLButtonElement>('button.more')!.click()
    await flush()
    expect(root.querySelectorAll('tbody tr')).toHaveLength(400)
  })

  it('refreshes, connects and changes the period / sport', async () => {
    await start()
    app.navigate('mywhoosh')
    byTestId('refresh')!.click()
    await flush()
    expect(api.callsTo('source:refresh').at(-1)!.args).toEqual(['mywhoosh', false])
    const days = byTestId('MYWHOOSH_DAYS') as HTMLSelectElement
    days.value = '90'
    days.dispatchEvent(new Event('change'))
    await flush()
    expect(api.callsTo('settings:save').at(-1)!.args).toEqual([{ MYWHOOSH_DAYS: '90' }])
    byTestId('source-disconnect')!.click()
    expect(api.callsTo('source:disconnect')).toHaveLength(1)

    app.navigate('strava')
    expect(byTestId('STRAVA_SPORT_TYPE')).not.toBeNull()
    byTestId('source-connect')!.click()
    await flush()
    expect(api.callsTo('source:connect').at(-1)!.args).toEqual(['strava'])
  })

  it('shows an empty state that connects then fetches', async () => {
    await start()
    app.navigate('strava')
    expect(root.textContent).toContain('Connect your Strava account')
    byTestId('empty-action')!.click()
    await flush()
    await flush()
    expect(api.callsTo('source:connect')).toHaveLength(1)
    expect(api.callsTo('source:refresh').at(-1)!.args).toEqual(['strava', false])
  })
})

describe('Settings view', () => {
  it('saves only changed values and secrets that were typed', async () => {
    await start()
    app.navigate('settings')
    const age = byTestId('setting-AGE') as HTMLInputElement
    age.value = '50'
    age.dispatchEvent(new Event('input'))
    ;(byTestId('setting-GARMIN_PASSWORD') as HTMLInputElement).value = 'pw'
    // touched but unchanged: not saved
    byTestId('setting-STRAVA_SPORT_TYPE')!.dispatchEvent(new Event('change'))
    ;(byTestId('settings-form') as HTMLFormElement).requestSubmit()
    await flush()
    expect(api.callsTo('settings:save').at(-1)!.args).toEqual([
      { AGE: '50', GARMIN_PASSWORD: 'pw' },
    ])
  })

  it('does nothing when nothing changed, and can forget saved secrets', async () => {
    api.settings = api.settings.map(s =>
      s.key === 'GARMIN_PASSWORD' ? { ...s, hasValue: true, origin: 'app' } : s,
    )
    await start()
    app.navigate('settings')
    ;(byTestId('settings-form') as HTMLFormElement).requestSubmit()
    await flush()
    expect(api.callsTo('settings:save')).toHaveLength(0)
    expect(root.querySelector('.toast')!.textContent).toContain('Nothing changed')
    const forget = [...root.querySelectorAll<HTMLButtonElement>('button')].find(
      b => b.textContent === 'Forget',
    )!
    forget.click()
    ;(byTestId('settings-form') as HTMLFormElement).requestSubmit()
    await flush()
    expect(api.callsTo('settings:save').at(-1)!.args).toEqual([{ GARMIN_PASSWORD: '' }])
  })

  it('runs the legacy import and reports what was imported', async () => {
    api.handlers['migrate:run'] = () => ({
      ok: true,
      value: {
        garminTokens: true,
        mywhooshSession: false,
        mywhooshSynced: 4,
        stravaCookie: false,
        stravaActivities: 10,
        stravaUploaded: 3,
        stravaFailed: 0,
        stravaFiles: 2,
        messages: [],
      },
    })
    await start()
    app.navigate('settings')
    byTestId('import')!.click()
    await flush()
    await flush()
    expect(root.querySelector('.toast')!.textContent).toBe(
      'Imported Garmin session, 4 synced MyWhoosh rides, 10 Strava activities, 3 uploaded, 2 FIT files.',
    )
  })

  it('keeps typed values when unrelated updates arrive', async () => {
    await start()
    app.navigate('settings')
    ;(byTestId('setting-AGE') as HTMLInputElement).value = '61'
    api.emit('log', { level: 'error', message: 'x', time: new Date().toISOString() })
    api.emit('busy', { ...IDLE, strava: true })
    await flush()
    expect((byTestId('setting-AGE') as HTMLInputElement).value).toBe('61')
  })
})

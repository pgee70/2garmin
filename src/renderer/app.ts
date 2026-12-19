import type { RendererApi } from '../shared/ipc'
import { IDLE } from '../shared/types'
import type {
  ActivityItem,
  BusyState,
  AppInfo,
  Connections,
  LogEntry,
  Progress,
  PromptRequest,
  Result,
  SettingKey,
  SettingView,
  SourceId,
} from '../shared/types'
import { cachedImg, h, icon, replaceChildren } from './dom'
import { formatTime, type StatusFilter } from './format'
import { renderHome } from './views/home'
import { renderSettings } from './views/settings'
import { renderSource } from './views/source'

export type View = 'home' | 'settings' | SourceId

export interface SourceMeta {
  name: string
  logo: string
  tagline: string
  description: string
  site: string
}

export const SOURCES: Record<SourceId, SourceMeta> = {
  mywhoosh: {
    name: 'MyWhoosh',
    logo: 'assets/brands/mywhoosh.png',
    tagline: 'Indoor cycling',
    description:
      'Downloads your rides and fixes the FIT files — power, heart-rate and cadence averages, no fake temperature, Garmin device identity — so Garmin Connect computes Training Effect, VO2max and training load.',
    site: 'https://www.mywhoosh.com/',
  },
  strava: {
    name: 'Strava',
    logo: 'assets/brands/strava.png',
    tagline: 'Bulk export',
    description:
      'Exports the original files you uploaded to Strava, converts TCX to FIT with the correct sport type, and uploads them to Garmin Connect.',
    site: 'https://www.strava.com/',
  },
}

export interface AppState {
  view: View
  info: AppInfo | null
  connections: Connections
  activities: Record<SourceId, ActivityItem[]>
  loaded: Record<SourceId, boolean>
  selected: Record<SourceId, Set<string>>
  filter: Record<SourceId, StatusFilter>
  limit: Record<SourceId, number>
  busy: BusyState
  progress: Record<SourceId, Progress | null>
  logs: LogEntry[]
  logOpen: boolean
  unreadErrors: number
}

const PAGE_SIZE = 200

export class App {
  state: AppState = {
    view: 'home',
    info: null,
    connections: {
      garmin: { connected: false },
      mywhoosh: { connected: false },
      strava: { connected: false },
    },
    activities: { mywhoosh: [], strava: [] },
    loaded: { mywhoosh: false, strava: false },
    selected: { mywhoosh: new Set(), strava: new Set() },
    filter: { mywhoosh: 'all', strava: 'all' },
    limit: { mywhoosh: PAGE_SIZE, strava: PAGE_SIZE },
    busy: { ...IDLE },
    progress: { mywhoosh: null, strava: null },
    logs: [],
    logOpen: false,
    unreadErrors: 0,
  }

  private readonly main: HTMLElement
  private readonly header: HTMLElement
  private readonly logPanel: HTMLElement
  private readonly logList: HTMLElement
  private readonly modalRoot: HTMLElement
  private readonly toastRoot: HTMLElement
  private renderQueued = false
  settingsCache: SettingView[] | null = null

  constructor(
    private readonly root: HTMLElement,
    readonly api: RendererApi,
  ) {
    this.header = h('header', { class: 'topbar' })
    this.main = h('main', { class: 'content', id: 'view' })
    this.logList = h('ol', { class: 'log-list', 'aria-live': 'polite' })
    this.logPanel = h(
      'section',
      { class: 'log-panel', 'aria-label': 'Activity log' },
      h(
        'div',
        { class: 'log-header' },
        h('strong', null, 'Log'),
        h(
          'button',
          { class: 'btn ghost small', onClick: () => this.toggleLog(false) },
          icon('x', 14),
          'Close',
        ),
      ),
      this.logList,
    )
    this.modalRoot = h('div', { class: 'modal-root' })
    this.toastRoot = h('div', { class: 'toast-root', role: 'status' })
    replaceChildren(root, this.header, this.main, this.logPanel, this.modalRoot, this.toastRoot)
  }

  async start(): Promise<void> {
    this.api.on('log', entry => this.addLog(entry))
    this.api.on('busy', busy => {
      this.state.busy = busy
      for (const source of ['mywhoosh', 'strava'] as SourceId[]) {
        if (!busy[source]) this.state.progress[source] = null
      }
      this.render()
    })
    this.api.on('progress', progress => {
      this.state.progress[progress.source] = progress
      this.render()
    })
    this.api.on('activity-updated', item => this.updateActivity(item))
    this.api.on('connections-changed', connections => {
      this.state.connections = connections
      this.render()
    })
    this.api.on('prompt', request => this.showPrompt(request))

    const [info, connections, logs, settings] = await Promise.all([
      this.api.invoke('app:info'),
      this.api.invoke('connections:get'),
      this.api.invoke('logs:get'),
      this.api.invoke('settings:get'),
    ])
    this.settingsCache = settings
    this.state.info = info
    this.state.connections = connections
    for (const entry of logs) this.addLog(entry, false)
    await Promise.all([this.loadActivities('mywhoosh'), this.loadActivities('strava')])
    this.render()
  }

  // ----------------------------------------------------------------- state

  navigate(view: View): void {
    this.state.view = view
    this.renderNow(true)
  }

  async loadActivities(source: SourceId): Promise<void> {
    this.state.activities[source] = await this.api.invoke('source:list', source)
    this.state.loaded[source] = true
    const ids = new Set(this.state.activities[source].map(a => a.id))
    for (const id of this.state.selected[source])
      if (!ids.has(id)) this.state.selected[source].delete(id)
    this.render()
  }

  private updateActivity(item: ActivityItem): void {
    const list = this.state.activities[item.source]
    const index = list.findIndex(a => a.id === item.id)
    if (index >= 0) list[index] = item
    else list.unshift(item)
    this.render()
  }

  async refreshSettings(): Promise<void> {
    this.settingsCache = await this.api.invoke('settings:get')
    this.render()
  }

  /** Effective (non-secret) setting value. */
  setting(key: SettingKey): string {
    return this.settingsCache?.find(s => s.key === key)?.value ?? ''
  }

  showMore(source: SourceId): void {
    this.state.limit[source] += PAGE_SIZE
    this.render()
  }

  /** Runs an IPC operation returning a Result, surfacing errors as toasts. */
  async run<T>(operation: () => Promise<Result<T>>, success?: string): Promise<Result<T>> {
    let result: Result<T>
    try {
      result = await operation()
    } catch (error) {
      result = { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
    if (!result.ok && result.error && result.error !== 'Cancelled.')
      this.toast(result.error, 'error')
    else if (result.ok && success) this.toast(success, 'success')
    return result
  }

  // ---------------------------------------------------------------- render

  render(): void {
    if (this.renderQueued) return
    this.renderQueued = true
    queueMicrotask(() => {
      this.renderQueued = false
      this.renderNow()
    })
  }

  renderNow(force = false): void {
    this.renderHeader()
    this.root.classList.toggle('log-open', this.state.logOpen)
    const { view } = this.state
    const previous = this.main.dataset.view
    // the settings form owns its inputs: don't wipe what the user is typing
    if (view === 'settings' && previous === 'settings' && !force) return
    const content =
      view === 'home'
        ? renderHome(this)
        : view === 'settings'
          ? renderSettings(this)
          : renderSource(this, view)
    replaceChildren(this.main, content)
    this.main.dataset.view = view
    if (previous !== view) this.main.scrollTop = 0
  }

  private renderHeader(): void {
    const { connections, view, unreadErrors, busy } = this.state
    const garmin = connections.garmin
    replaceChildren(
      this.header,
      h(
        'button',
        { class: 'brand', onClick: () => this.navigate('home'), title: 'Dashboard' },
        cachedImg('brand', { src: 'assets/icon.png', alt: '', width: 28, height: 28 }),
        h('span', null, '2Garmin'),
      ),
      h(
        'nav',
        { class: 'tabs', 'aria-label': 'Sources' },
        (['home', 'mywhoosh', 'strava'] as View[]).map(v =>
          h(
            'button',
            {
              class: `tab${view === v ? ' active' : ''}`,
              onClick: () => this.navigate(v),
              'aria-current': view === v ? 'page' : undefined,
              'data-testid': `tab-${v}`,
            },
            v === 'home'
              ? 'Dashboard'
              : [
                  cachedImg(`tab-${v}`, {
                    src: SOURCES[v as SourceId].logo,
                    alt: '',
                    class: `tab-logo ${v}`,
                  }),
                  SOURCES[v as SourceId].name,
                ],
          ),
        ),
      ),
      h(
        'div',
        { class: 'topbar-right' },
        Object.values(busy).some(Boolean)
          ? h('span', { class: 'spinner', title: 'Working…' })
          : null,
        h(
          'button',
          {
            class: `garmin-chip ${garmin.connected ? 'on' : 'off'}`,
            title: garmin.connected
              ? `Connected to Garmin Connect${garmin.account ? ` as ${garmin.account}` : ''}`
              : 'Connect Garmin',
            'data-testid': 'garmin-chip',
            onClick: () => (garmin.connected ? this.navigate('settings') : this.connectGarmin()),
          },
          h('span', { class: 'dot' }),
          garmin.connected ? `Garmin · ${garmin.account ?? 'connected'}` : 'Connect Garmin',
        ),
        h(
          'button',
          {
            class: 'icon-btn',
            title: 'Log',
            onClick: () => this.toggleLog(),
            'data-testid': 'log-toggle',
          },
          icon('log', 18),
          unreadErrors ? h('span', { class: 'badge-count' }, String(unreadErrors)) : null,
        ),
        h(
          'button',
          {
            class: `icon-btn${view === 'settings' ? ' active' : ''}`,
            title: 'Settings',
            onClick: () => this.navigate('settings'),
            'data-testid': 'tab-settings',
          },
          icon('settings', 18),
        ),
      ),
    )
  }

  /** Whether a task for this source (or an import) is running. */
  isBusy(source: SourceId): boolean {
    return this.state.busy[source] || this.state.busy.import
  }

  async connectGarmin(): Promise<void> {
    await this.run(() => this.api.invoke('garmin:connect'))
  }

  // ------------------------------------------------------------------- log

  toggleLog(open = !this.state.logOpen): void {
    this.state.logOpen = open
    if (open) this.state.unreadErrors = 0
    this.render()
    if (open) queueMicrotask(() => this.logList.lastElementChild?.scrollIntoView({ block: 'end' }))
  }

  private addLog(entry: LogEntry, live = true): void {
    this.state.logs.push(entry)
    if (this.state.logs.length > 1000) {
      this.state.logs.shift()
      this.logList.firstElementChild?.remove()
    }
    this.logList.appendChild(
      h(
        'li',
        { class: `log-${entry.level}` },
        h('time', null, formatTime(entry.time)),
        h('span', null, entry.message),
      ),
    )
    if (live && entry.level === 'error' && !this.state.logOpen) {
      this.state.unreadErrors++
      this.render()
    }
    if (this.state.logOpen) this.logList.lastElementChild?.scrollIntoView({ block: 'end' })
  }

  // ---------------------------------------------------------------- prompts

  showPrompt(request: PromptRequest): void {
    const input =
      request.kind === 'confirm'
        ? null
        : h('input', {
            type: request.kind === 'password' ? 'password' : 'text',
            placeholder: request.placeholder ?? '',
            inputmode: request.kind === 'code' ? 'numeric' : undefined,
            autocomplete:
              request.kind === 'code'
                ? 'one-time-code'
                : request.kind === 'password'
                  ? 'current-password'
                  : 'username',
            'data-testid': 'prompt-input',
          })
    let answered = false
    const respond = (value: string | null) => {
      if (answered) return
      answered = true
      void this.api.invoke('prompt:respond', request.id, value)
      overlay.remove()
    }
    const form = h(
      'form',
      {
        class: 'modal',
        role: 'dialog',
        'aria-modal': 'true',
        'aria-labelledby': `prompt-${request.id}`,
        onSubmit: (e: Event) => {
          e.preventDefault()
          respond(input ? input.value : 'yes')
        },
      },
      h('h2', { id: `prompt-${request.id}` }, request.title),
      h('p', null, request.message),
      input,
      h(
        'div',
        { class: 'modal-actions' },
        h(
          'button',
          {
            type: 'button',
            class: 'btn ghost cancel',
            onClick: () => respond(null),
            'data-testid': 'prompt-cancel',
          },
          icon('x', 16),
          'Cancel',
        ),
        h(
          'button',
          { type: 'submit', class: 'btn primary', 'data-testid': 'prompt-ok' },
          request.kind === 'confirm' ? 'Yes' : 'Continue',
        ),
      ),
    )
    const overlay = h(
      'div',
      {
        class: 'modal-overlay',
        onKeydown: (e: KeyboardEvent) => {
          if (e.key === 'Escape') respond(null)
        },
      },
      form,
    )
    this.modalRoot.appendChild(overlay)
    queueMicrotask(() => (input ?? form.querySelector('button[type=submit]'))?.focus())
  }

  toast(message: string, kind: 'success' | 'error' | 'info' = 'info'): void {
    const el = h(
      'div',
      { class: `toast ${kind}`, role: kind === 'error' ? 'alert' : 'status' },
      icon(kind === 'error' ? 'alert' : kind === 'success' ? 'check' : 'log', 16),
      h('span', null, message),
    )
    this.toastRoot.appendChild(el)
    setTimeout(() => el.remove(), kind === 'error' ? 8000 : 4000)
  }
}

import type {
  EventChannel,
  IpcEventMap,
  IpcInvokeMap,
  InvokeChannel,
  RendererApi,
} from '../../../src/shared/ipc'
import type { ActivityItem, SettingView } from '../../../src/shared/types'
import { SETTING_KEYS, SECRET_KEYS } from '../../../src/shared/types'

type Handlers = { [C in InvokeChannel]?: (...args: IpcInvokeMap[C]['args']) => unknown }

export class FakeApi implements RendererApi {
  calls: { channel: InvokeChannel; args: unknown[] }[] = []
  private listeners = new Map<EventChannel, Set<(payload: never) => void>>()
  activities: Record<'mywhoosh' | 'strava', ActivityItem[]> = { mywhoosh: [], strava: [] }
  settings: SettingView[] = SETTING_KEYS.map(key => ({
    key,
    value:
      (
        { AGE: '40', STRAVA_SPORT_TYPE: 'Rowing', GARMIN_DOMAIN: 'garmin.com' } as Record<
          string,
          string
        >
      )[key] ?? '',
    hasValue: ['AGE', 'STRAVA_SPORT_TYPE', 'GARMIN_DOMAIN'].includes(key),
    origin: 'default',
    secret: SECRET_KEYS.includes(key),
  }))
  handlers: Handlers = {}

  invoke<C extends InvokeChannel>(
    channel: C,
    ...args: IpcInvokeMap[C]['args']
  ): Promise<IpcInvokeMap[C]['result']> {
    this.calls.push({ channel, args })
    const custom = this.handlers[channel] as ((...a: unknown[]) => unknown) | undefined
    if (custom) return Promise.resolve(custom(...args) as IpcInvokeMap[C]['result'])
    const defaults: Partial<Record<InvokeChannel, unknown>> = {
      'app:info': {
        version: '9.9.9',
        dataDir: '/data',
        packaged: false,
        platform: 'darwin',
        sportTypes: [
          { value: 'Rowing', label: 'Rowing' },
          { value: 'Run', label: 'Run' },
        ],
        defaultTimezone: 'UTC',
      },
      'connections:get': {
        garmin: { connected: false },
        mywhoosh: { connected: true, account: 'rider@example.com' },
        strava: { connected: false },
      },
      'logs:get': [{ level: 'info', message: 'hello', time: '2026-01-01T00:00:00Z' }],
      'settings:get': this.settings,
      'source:list': this.activities[args[0] as 'mywhoosh' | 'strava'] ?? [],
    }
    return Promise.resolve(
      (channel in defaults ? defaults[channel] : { ok: true }) as IpcInvokeMap[C]['result'],
    )
  }

  on<E extends EventChannel>(event: E, listener: (payload: IpcEventMap[E]) => void): () => void {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set())
    this.listeners.get(event)!.add(listener as (payload: never) => void)
    return () => this.listeners.get(event)!.delete(listener as (payload: never) => void)
  }

  emit<E extends EventChannel>(event: E, payload: IpcEventMap[E]): void {
    for (const l of this.listeners.get(event) ?? []) (l as (p: IpcEventMap[E]) => void)(payload)
  }

  callsTo(channel: InvokeChannel) {
    return this.calls.filter(c => c.channel === channel)
  }
}

export function activity(overrides: Partial<ActivityItem> = {}): ActivityItem {
  return {
    source: 'mywhoosh',
    id: 'a1',
    name: 'Ride',
    startTime: '2026-11-02T06:30:00.000Z',
    distanceMeters: 30500,
    durationSeconds: 3700,
    avgPower: 210,
    avgHeartRate: 140,
    status: 'new',
    ...overrides,
  }
}

export const flush = () => new Promise(resolve => setTimeout(resolve, 0))

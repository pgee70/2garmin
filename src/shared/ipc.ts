// Typed IPC contract between the renderer and the main process.

import type {
  ActivityItem,
  BusyState,
  TaskKey,
  AppInfo,
  Connections,
  LogEntry,
  MigrationSummary,
  Progress,
  PromptRequest,
  Result,
  SettingView,
  SettingsValues,
  SourceId,
} from './types'

/** Request/response calls (renderer -> main, via ipcRenderer.invoke). */
export interface IpcInvokeMap {
  'app:info': { args: []; result: AppInfo }
  'app:open-data-folder': { args: []; result: void }
  'app:open-external': { args: [url: string]; result: void }
  'connections:get': { args: []; result: Connections }
  'settings:get': { args: []; result: SettingView[] }
  'settings:save': { args: [values: SettingsValues]; result: Result }
  'garmin:connect': { args: []; result: Result }
  'garmin:disconnect': { args: []; result: Result }
  'source:connect': { args: [source: SourceId]; result: Result }
  'source:disconnect': { args: [source: SourceId]; result: Result }
  'source:list': { args: [source: SourceId]; result: ActivityItem[] }
  'source:refresh': { args: [source: SourceId, full?: boolean]; result: Result<ActivityItem[]> }
  'sync:upload': { args: [source: SourceId, ids: string[]]; result: Result }
  'sync:reset': { args: [source: SourceId, ids: string[]]; result: Result }
  'sync:cancel': { args: [task?: TaskKey]; result: void }
  'migrate:run': {
    args: [options?: { pickStravaFolder?: boolean }]
    result: Result<MigrationSummary>
  }
  'prompt:respond': { args: [id: number, value: string | null]; result: void }
  'logs:get': { args: []; result: LogEntry[] }
}

/** Events pushed from main to the renderer (webContents.send). */
export interface IpcEventMap {
  log: LogEntry
  progress: Progress
  'activity-updated': ActivityItem
  'connections-changed': Connections
  prompt: PromptRequest
  busy: BusyState
}

export type InvokeChannel = keyof IpcInvokeMap
export type EventChannel = keyof IpcEventMap

export const INVOKE_CHANNELS: readonly InvokeChannel[] = [
  'app:info',
  'app:open-data-folder',
  'app:open-external',
  'connections:get',
  'settings:get',
  'settings:save',
  'garmin:connect',
  'garmin:disconnect',
  'source:connect',
  'source:disconnect',
  'source:list',
  'source:refresh',
  'sync:upload',
  'sync:reset',
  'sync:cancel',
  'migrate:run',
  'prompt:respond',
  'logs:get',
]

export const EVENT_CHANNELS: readonly EventChannel[] = [
  'log',
  'progress',
  'activity-updated',
  'connections-changed',
  'prompt',
  'busy',
]

/** The API exposed to the renderer as `window.api`. */
export interface RendererApi {
  invoke<C extends InvokeChannel>(
    channel: C,
    ...args: IpcInvokeMap[C]['args']
  ): Promise<IpcInvokeMap[C]['result']>
  on<E extends EventChannel>(event: E, listener: (payload: IpcEventMap[E]) => void): () => void
}

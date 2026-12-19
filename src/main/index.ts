// Electron main process: window, IPC and wiring of the core SyncService.

import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  safeStorage,
  shell,
  type IpcMainInvokeEvent,
} from 'electron'
import { AsyncLocalStorage } from 'node:async_hooks'
import fs from 'node:fs'
import path from 'node:path'
import { base64Codec, SettingsStore, type SecretCodec } from '../core/config/settings'
import { resolveEndpoints } from '../core/endpoints'
import { errorMessage, MemoryLogger } from '../core/log'
import { legacyLocations, migrateLegacy } from '../core/migrate'
import { SPORT_TYPES } from '../core/strava/sport-types'
import { SyncService, type UiBridge } from '../core/sync/service'
import { AuthRequiredError, CancelledError } from '../core/util'
import type { IpcEventMap, IpcInvokeMap, InvokeChannel } from '../shared/ipc'
import {
  IDLE,
  type BusyState,
  type PromptRequest,
  type Result,
  type TaskKey,
} from '../shared/types'
import { ElectronStravaBrowser } from './strava-browser'

app.setName('2Garmin')

const isDev = !app.isPackaged
const repoRoot = path.resolve(__dirname, '..', '..')

function dataDir(): string {
  if (process.env.TWOGARMIN_DATA_DIR) return path.resolve(process.env.TWOGARMIN_DATA_DIR)
  return isDev ? path.join(repoRoot, 'data') : app.getPath('userData')
}

let win: BrowserWindow | null = null
const logger = new MemoryLogger()
let service: SyncService
let settings: SettingsStore

// ------------------------------------------------------------------- events

function send<E extends keyof IpcEventMap>(event: E, payload: IpcEventMap[E]): void {
  if (win && !win.isDestroyed()) win.webContents.send(event, payload)
}

// ------------------------------------------------------------------ prompts

// Each prompt belongs to the task that raised it (tracked through async
// context), so cancelling one task never dismisses another task's prompt.
const taskContext = new AsyncLocalStorage<TaskKey>()

let promptCounter = 0
const pendingPrompts = new Map<
  number,
  { task: TaskKey | undefined; resolve: (value: string | null) => void }
>()

function prompt(request: Omit<PromptRequest, 'id'>): Promise<string | null> {
  const id = ++promptCounter
  const task = taskContext.getStore()
  return new Promise(resolve => {
    pendingPrompts.set(id, { task, resolve })
    send('prompt', { ...request, id })
  })
}

/** Cancels the prompts of one task, or all prompts. */
function cancelPrompts(task?: TaskKey): void {
  for (const [id, pending] of pendingPrompts) {
    if (task && pending.task !== task) continue
    pendingPrompts.delete(id)
    pending.resolve(null)
  }
}

// ------------------------------------------------------- long operations

const running = new Map<TaskKey, AbortController>()
const BUSY = { ok: false, error: 'Wait for the current task to finish (or cancel it) first.' }

function busyState(): BusyState {
  const state = { ...IDLE }
  for (const key of running.keys()) state[key] = true
  return state
}

/** True when a task with this key can start now. */
function canStart(key: TaskKey): boolean {
  if (running.has('import')) return false
  if (key === 'import') return running.size === 0
  return !running.has(key)
}

async function exclusive<T>(
  key: TaskKey,
  operation: (signal: AbortSignal) => Promise<T>,
): Promise<Result<T>> {
  if (!canStart(key)) {
    return {
      ok: false,
      error: running.has('import')
        ? 'Wait for the import to finish first.'
        : 'That is already running — wait for it to finish (or cancel it).',
    }
  }
  const controller = new AbortController()
  running.set(key, controller)
  send('busy', busyState())
  try {
    const value = await taskContext.run(key, () => operation(controller.signal))
    return value === undefined ? { ok: true } : { ok: true, value }
  } catch (error) {
    if (error instanceof CancelledError || controller.signal.aborted) {
      logger.warn('Cancelled.')
      return { ok: false, error: 'Cancelled.' }
    }
    if (!(error instanceof AuthRequiredError)) console.error(error)
    logger.error(errorMessage(error))
    return { ok: false, error: errorMessage(error) }
  } finally {
    running.delete(key)
    cancelPrompts(key)
    send('busy', busyState())
    send('connections-changed', service.connections())
  }
}

/** OS keychain encryption (Electron safeStorage, async API), or base64 when unavailable. */
async function safeStorageCodec(): Promise<SecretCodec> {
  if (!(await safeStorage.isAsyncEncryptionAvailable())) return base64Codec
  return {
    secure: true,
    encrypt: async plain => (await safeStorage.encryptStringAsync(plain)).toString('base64'),
    decrypt: async stored => {
      const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(
        Buffer.from(stored, 'base64'),
      )
      return { value: result, reEncrypt: shouldReEncrypt }
    },
  }
}

// ---------------------------------------------------------------------- IPC

type Handler<C extends InvokeChannel> = (
  ...args: IpcInvokeMap[C]['args']
) => IpcInvokeMap[C]['result'] | Promise<IpcInvokeMap[C]['result']>

function handle<C extends InvokeChannel>(channel: C, handler: Handler<C>): void {
  ipcMain.handle(channel, (event: IpcMainInvokeEvent, ...args: unknown[]) => {
    // only answer our own window
    if (!win || event.sender !== win.webContents) throw new Error('Unexpected IPC sender')
    return handler(...(args as IpcInvokeMap[C]['args']))
  })
}

function registerIpc(): void {
  handle('app:info', () => ({
    version: app.getVersion(),
    dataDir: dataDir(),
    packaged: app.isPackaged,
    platform: process.platform,
    sportTypes: SPORT_TYPES.map(s => ({ value: s.stravaType, label: s.label })),
    defaultTimezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  }))
  handle('app:open-data-folder', async () => {
    fs.mkdirSync(dataDir(), { recursive: true })
    await shell.openPath(dataDir())
  })
  handle('app:open-external', async url => {
    if (/^https:\/\//.test(url)) await shell.openExternal(url)
  })
  handle('connections:get', () => service.connections())
  handle('settings:get', () => settings.views())
  handle('settings:save', async values => {
    // switching Garmin region would swap the client under a running upload
    if (
      running.size &&
      values.GARMIN_DOMAIN &&
      values.GARMIN_DOMAIN !== settings.get('GARMIN_DOMAIN')
    ) {
      return BUSY
    }
    try {
      await settings.save(values)
      send('connections-changed', service.connections())
      return { ok: true }
    } catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
  })
  handle('garmin:connect', () => exclusive('garmin', () => service.connectGarmin()))
  handle('garmin:disconnect', async () => {
    if (running.size) return BUSY
    service.disconnectGarmin()
    return { ok: true }
  })
  handle('source:connect', source => exclusive(source, () => service.connect(source)))
  handle('source:disconnect', async source => {
    if (running.has(source) || running.has('import')) return BUSY
    service.disconnect(source)
    return { ok: true }
  })
  handle('source:list', source => service.list(source))
  handle('source:refresh', (source, full) =>
    exclusive(source, signal => service.refresh(source, !!full, signal)),
  )
  handle('sync:upload', (source, ids) =>
    exclusive(source, async signal => {
      await service.upload(source, ids, signal)
    }),
  )
  handle('sync:reset', async (source, ids) => {
    if (running.has(source) || running.has('import')) return BUSY
    service.reset(source, ids)
    return { ok: true }
  })
  handle('sync:cancel', task => {
    for (const [key, controller] of running) {
      if (task && key !== task) continue
      logger.warn('Cancelling…')
      controller.abort()
    }
    cancelPrompts(task)
  })
  handle('migrate:run', options =>
    exclusive('import', async () => {
      const legacy = legacyLocations()
      const stravaDirs = [legacy.stravaExporter]
      if (options?.pickStravaFolder) {
        const picked = await dialog.showOpenDialog(win!, {
          title: 'Choose the Strava exporter "data" folder',
          properties: ['openDirectory'],
        })
        if (picked.canceled || !picked.filePaths[0]) throw new CancelledError()
        stravaDirs.push(picked.filePaths[0])
      }
      const summary = migrateLegacy({
        dataDir: dataDir(),
        settings,
        mywhoosh2garminDir: legacy.mywhoosh2garmin,
        stravaDataDirs: stravaDirs,
        stravaSportType: settings.get('STRAVA_SPORT_TYPE'),
      })
      service.reload()
      for (const message of summary.messages) logger.info(message)
      logger.success('Import finished.')
      return summary
    }),
  )
  handle('prompt:respond', (id, value) => {
    const pending = pendingPrompts.get(id)
    pendingPrompts.delete(id)
    pending?.resolve(value)
  })
  handle('logs:get', () => logger.entries())
}

// ------------------------------------------------------------------- window

function createWindow(): void {
  win = new BrowserWindow({
    width: 1180,
    height: 800,
    minWidth: 880,
    minHeight: 600,
    title: '2Garmin',
    backgroundColor: '#0f1420',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, '..', 'preload', 'index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  win.once('ready-to-show', () => win?.show())
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', event => event.preventDefault())
  win.webContents.on('did-finish-load', () => send('busy', busyState()))
  win.on('closed', () => {
    win = null
    // nobody can answer prompts or press Cancel any more
    for (const controller of running.values()) controller.abort()
    cancelPrompts()
  })
  void win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'))
}

app.whenReady().then(async () => {
  fs.mkdirSync(dataDir(), { recursive: true, mode: 0o700 })
  settings = new SettingsStore({
    file: path.join(dataDir(), 'settings.json'),
    codec: await safeStorageCodec(),
  })
  await settings.load()
  const ui: UiBridge = {
    prompt,
    progress: p => send('progress', p),
    activityUpdated: item => send('activity-updated', item),
    connectionsChanged: c => send('connections-changed', c),
  }
  const fast = process.env.TWOGARMIN_FAST === '1'
  service = new SyncService({
    dataDir: dataDir(),
    settings,
    // endpoint overrides are for development and the end-to-end tests only
    endpoints: resolveEndpoints(isDev || process.env.TWOGARMIN_E2E === '1' ? process.env : {}),
    ui,
    logger,
    stravaBrowser: new ElectronStravaBrowser(logger, () => win),
    stravaBrowserDownloads: process.env.TWOGARMIN_STRAVA_DOWNLOAD === 'browser',
    ...(fast ? { delays: { stravaList: [0, 0], stravaExport: [0, 0], upload: [0, 0] } } : {}),
  })
  logger.subscribe(entry => send('log', entry))
  logger.info(`2Garmin ${app.getVersion()} — data folder: ${dataDir()}`)
  registerIpc()
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin' || process.env.TWOGARMIN_E2E === '1') app.quit()
})

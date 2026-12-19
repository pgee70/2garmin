// Preload bridge: exposes a minimal, channel-whitelisted API as window.api.

import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { EVENT_CHANNELS, INVOKE_CHANNELS, type RendererApi } from '../shared/ipc'

const api: RendererApi = {
  invoke: (channel, ...args) => {
    if (!INVOKE_CHANNELS.includes(channel))
      return Promise.reject(new Error(`Blocked IPC channel ${channel}`))
    return ipcRenderer.invoke(channel, ...args)
  },
  on: (event, listener) => {
    if (!EVENT_CHANNELS.includes(event)) throw new Error(`Blocked IPC event ${event}`)
    const wrapped = (_e: IpcRendererEvent, payload: unknown) => listener(payload as never)
    ipcRenderer.on(event, wrapped)
    return () => {
      ipcRenderer.removeListener(event, wrapped)
    }
  },
}

contextBridge.exposeInMainWorld('api', api)

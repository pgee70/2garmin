import type { RendererApi } from '../shared/ipc'
import { App } from './app'

declare global {
  interface Window {
    api: RendererApi
  }
}

const root = document.getElementById('app')
if (root) {
  const app = new App(root, window.api)
  app.start().catch(error => {
    root.textContent = `2Garmin failed to start: ${error instanceof Error ? error.message : String(error)}`
  })
}

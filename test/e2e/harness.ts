import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { decodeFit, encodeFit, getNumber, setField } from '../../src/core/fit/codec'
import { MESG } from '../../src/core/fit/profile'
import { startMockServer, type MockServer } from '../mock-server/server'

export const ROOT = path.resolve(__dirname, '../..')
const FIXTURES = path.join(ROOT, 'test/fixtures')

export interface Harness {
  app: ElectronApplication
  page: Page
  server: MockServer
  dataDir: string
  close(): Promise<void>
}

export function seed(server: MockServer): void {
  const now = Math.floor(Date.now() / 1000)
  const sample = fs.readFileSync(path.join(FIXTURES, 'fit/mywhoosh-sample.fit'))
  for (let i = 0; i < 3; i++) {
    const file = decodeFit(sample)
    for (const m of file.messages) {
      if (m.global === MESG.session) setField(m, 2, 0x86, getNumber(m, 2)! - i * 86400)
    }
    server.state.mywhoosh.activities.push({
      id: `ride-${i}`,
      title: ['Alpe du Zwift? No — Alula climb', 'Recovery spin', 'Sprint intervals'][i]!,
      date: now - i * 86400,
      startDatetime: new Date((now - i * 86400) * 1000).toISOString(),
      activityFileId: `file-${i}`,
      distance: 32.4 - i * 5,
      rideDuration: `01:0${i}:30.000`,
      watt: 215 - i * 20,
      heartrate: 148 - i * 6,
    })
    server.state.mywhoosh.fitFiles[`file-${i}`] = encodeFit(file)
  }
  server.state.strava.activities.push(
    {
      id: 777,
      name: 'Morning Row',
      start_time: '2026-03-14T19:45:10+0000',
      distance_raw: 2612,
      elapsed_time_raw: 600,
      sport_type: 'Rowing',
    },
    {
      id: 666,
      name: 'Evening Row',
      start_time: '2026-07-02T21:10:00+0000',
      distance_raw: 1944,
      elapsed_time_raw: 600,
      sport_type: 'Rowing',
    },
  )
  server.state.strava.originals['777'] = {
    fileName: 'Morning Row.tcx',
    data: fs.readFileSync(path.join(FIXTURES, 'tcx/rowing-indoor.tcx')),
  }
  server.state.strava.originals['666'] = {
    fileName: 'Evening Row.tcx',
    data: fs.readFileSync(path.join(FIXTURES, 'tcx/run-outdoor.tcx')),
  }
}

export async function launch(
  options: { env?: Record<string, string>; server?: MockServer; dataDir?: string } = {},
): Promise<Harness> {
  const server = options.server ?? (await startMockServer())
  if (!options.server) seed(server)
  const dataDir = options.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), '2garmin-e2e-'))
  const app = await electron.launch({
    args: ['--use-mock-keychain', '--password-store=basic', ROOT],
    cwd: ROOT,
    env: {
      ...process.env,
      TWOGARMIN_DATA_DIR: dataDir,
      TWOGARMIN_ENDPOINTS: JSON.stringify(server.endpoints),
      TWOGARMIN_FAST: '1',
      TWOGARMIN_E2E: '1',
      ...options.env,
    },
  })
  const page = await app.firstWindow()
  await page.waitForSelector('[data-testid="source-card-mywhoosh"]')
  return {
    app,
    page,
    server,
    dataDir,
    async close() {
      await app.close()
      if (!options.server) await server.close()
    },
  }
}

/** Answers the in-app prompt modal. */
export async function answerPrompt(page: Page, value: string): Promise<void> {
  const input = page.getByTestId('prompt-input')
  await input.waitFor()
  // hold on to this very element: the next prompt may replace it immediately
  const handle = await input.elementHandle()
  await input.fill(value)
  await page.getByTestId('prompt-ok').click()
  await handle!.waitForElementState('hidden')
}

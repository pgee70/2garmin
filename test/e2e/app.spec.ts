import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { decodeFit, getNumber } from '../../src/core/fit/codec'
import { MESG } from '../../src/core/fit/profile'
import { answerPrompt, launch, type Harness } from './harness'

let h: Harness

test.describe.configure({ mode: 'serial' })

test.beforeAll(async () => {
  h = await launch()
})

test.afterAll(async () => {
  await h?.close()
})

test('shows the dashboard with both sources', async () => {
  const { page } = h
  await expect(page).toHaveTitle('2Garmin')
  await expect(page.getByTestId('source-card-mywhoosh')).toContainText('MyWhoosh')
  await expect(page.getByTestId('source-card-strava')).toContainText('Strava')
  await expect(page.getByTestId('garmin-chip')).toContainText('Connect Garmin')
  await page.screenshot({ path: 'test-results/screens/dashboard.png' })
})

test('connects Garmin with email, password and MFA code', async () => {
  const { page, server } = h
  server.state.garmin.mfaCode = '424242'
  await page.getByTestId('garmin-connect').click()
  await answerPrompt(page, 'athlete@example.com')
  await answerPrompt(page, 'garmin-pass')
  await answerPrompt(page, '424242')
  await expect(page.getByTestId('garmin-chip')).toContainText('Test Athlete')
  expect(fs.existsSync(path.join(h.dataDir, 'garmin', 'oauth1_token.json'))).toBe(true)
})

test('MyWhoosh: connect, list and upload fixed rides', async () => {
  const { page, server } = h
  await page.getByTestId('tab-mywhoosh').click()
  await page.getByTestId('empty-action').click()
  await answerPrompt(page, 'rider@example.com')
  await answerPrompt(page, 'whoosh-pass')
  const rows = page.getByTestId('activities').locator('tbody tr')
  await expect(rows).toHaveCount(3)
  await expect(page.getByTestId('upload-all')).toContainText('Upload all new (3)')
  await page.screenshot({ path: 'test-results/screens/mywhoosh.png' })

  await page.getByTestId('upload-ride-1').click()
  await expect(page.getByTestId('status-ride-1')).toHaveText('Uploaded')
  await page.getByTestId('upload-all').click()
  await expect(page.getByTestId('status-ride-0')).toHaveText('Uploaded')
  await expect(page.getByTestId('status-ride-2')).toHaveText('Uploaded')
  await expect(page.getByTestId('upload-all')).toContainText('All synced')

  expect(server.state.garmin.uploads).toHaveLength(3)
  for (const upload of server.state.garmin.uploads) {
    const fit = decodeFit(upload.data)
    expect(
      getNumber(
        fit.messages.find(m => m.global === MESG.fileId)!,
        1,
      ),
    ).toBe(1)
    const session = fit.messages.find(m => m.global === MESG.session)!
    expect(getNumber(session, 20)).toBeGreaterThan(0)
  }
})

test('Strava: log in through the browser window, convert and upload', async () => {
  const { page, server } = h
  await page.getByTestId('tab-strava').click()
  await page.getByTestId('empty-action').click()
  const rows = page.getByTestId('activities').locator('tbody tr')
  await expect(rows).toHaveCount(2)
  await page.screenshot({ path: 'test-results/screens/strava.png' })

  const before = server.state.garmin.uploads.length
  await page.getByTestId('upload-777').click()
  await expect(page.getByTestId('status-777')).toHaveText('Uploaded')
  const fit = decodeFit(server.state.garmin.uploads[before]!.data)
  const sport = fit.messages.find(m => m.global === MESG.sport)!
  expect([getNumber(sport, 0), getNumber(sport, 1)]).toEqual([4, 14]) // indoor rowing
  expect(fs.existsSync(path.join(h.dataDir, 'strava', 'files', '777.fit'))).toBe(true)

  // a second upload of the same activity is recognised as already on Garmin
  await page
    .getByRole('row', { name: /Morning Row/ })
    .getByRole('button', { name: 'Reset' })
    .click()
  await expect(page.getByTestId('status-777')).toHaveText('Not synced')
  await page.getByTestId('upload-777').click()
  await expect(page.getByTestId('status-777')).toHaveText('On Garmin')
})

test('MyWhoosh uploads while a slow Strava upload is still running', async () => {
  const { page, server } = h
  // re-enable Strava's activity and make its download slow
  await page.getByTestId('tab-strava').click()
  await page.getByRole('row', { name: /Evening Row/ }).waitFor()
  server.state.strava.downloadDelayMs = 4000
  await page.getByTestId('upload-666').click()
  await expect(page.getByTestId('cancel-busy').or(page.getByTestId('progress'))).toBeVisible()

  // meanwhile on MyWhoosh: reset a ride and upload it again
  await page.getByTestId('tab-mywhoosh').click()
  await expect(page.getByTestId('progress')).toHaveCount(0)
  await page
    .getByRole('row', { name: /Recovery spin/ })
    .getByRole('button', { name: 'Reset' })
    .click()
  await expect(page.getByTestId('status-ride-1')).toHaveText('Not synced')
  await page.getByTestId('upload-ride-1').click()
  await expect(page.getByTestId('status-ride-1')).toHaveText('On Garmin')

  // Strava finishes on its own
  await page.getByTestId('tab-strava').click()
  await expect(page.getByTestId('status-666')).toHaveText('Uploaded', { timeout: 20_000 })
  server.state.strava.downloadDelayMs = 0
})

test('filters activities by status', async () => {
  const { page } = h
  await page.getByTestId('filter-synced').click()
  await expect(page.getByTestId('activities').locator('tbody tr')).toHaveCount(2)
  await page.getByTestId('filter-pending').click()
  await expect(page.getByTestId('activities').locator('tbody tr')).toHaveCount(0)
  await page.getByTestId('filter-all').click()
})

test('settings: saves values and encrypts passwords', async () => {
  const { page } = h
  await page.getByTestId('tab-settings').click()
  await page.getByTestId('setting-AGE').fill('51')
  await page.getByTestId('setting-MYWHOOSH_PASSWORD').fill('super-secret-pw')
  await page.getByTestId('settings-save').click()
  await expect(page.getByText('Settings saved.')).toBeVisible()
  await expect(page.getByTestId('setting-AGE')).toHaveValue('51')
  await expect(page.getByTestId('setting-MYWHOOSH_PASSWORD')).toHaveAttribute(
    'placeholder',
    /saved/,
  )
  const raw = fs.readFileSync(path.join(h.dataDir, 'settings.json'), 'utf8')
  expect(raw).toContain('"AGE": "51"')
  expect(raw).not.toContain('super-secret-pw')
  await page.screenshot({ path: 'test-results/screens/settings.png', fullPage: true })
})

test('the dashboard summarises sync state', async () => {
  const { page } = h
  await page.getByTestId('tab-home').click()
  await expect(page.getByTestId('source-card-mywhoosh')).toContainText('3on Garmin')
  await page.evaluate("document.querySelectorAll('.toast').forEach(t => t.remove())")
  await page.screenshot({ path: 'test-results/screens/dashboard-final.png' })
  await page.getByTestId('log-toggle').click()
  await expect(page.locator('.log-list')).toContainText('Uploaded')
  await page.screenshot({ path: 'test-results/screens/dashboard-synced.png' })
})

import { expect, test } from '@playwright/test'
import { answerPrompt, launch, type Harness } from './harness'

// Exercises the Electron-window download path used when Strava refuses a
// plain HTTP download.
let h: Harness

test.beforeAll(async () => {
  h = await launch({ env: { TWOGARMIN_STRAVA_DOWNLOAD: 'browser' } })
})

test.afterAll(async () => {
  await h?.close()
})

test('downloads Strava originals through a browser window', async () => {
  const { page, server } = h
  server.state.strava.blockFetchDownloads = true
  await page.getByTestId('tab-strava').click()
  await page.getByTestId('empty-action').click()
  await expect(page.getByTestId('activities').locator('tbody tr')).toHaveCount(2)
  await page.getByTestId('upload-666').click()
  // Garmin is not connected yet: the upload asks for credentials first
  await answerPrompt(page, 'athlete@example.com')
  await answerPrompt(page, 'garmin-pass')
  await expect(page.getByTestId('status-666')).toHaveText('Uploaded')
  expect(server.state.garmin.uploads).toHaveLength(1)
})

test('cancelling a prompt cancels the operation', async () => {
  const { page } = h
  await page.getByTestId('tab-mywhoosh').click()
  await page.getByTestId('empty-action').click()
  await page.getByTestId('prompt-cancel').click()
  await expect(page.getByTestId('empty-action')).toBeEnabled()
  await expect(page.locator('.toast.error')).toHaveCount(0)
})

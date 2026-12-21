import { expect, test } from '@playwright/test'
import { E2E_DEV_BASE_URL } from '../playwright.config'

test('persists maps in IndexedDB and keeps the old head after a failed save', async ({ page }) => {
  await page.goto(`${E2E_DEV_BASE_URL}/`)
  const result = await page.evaluate('import("/test/fixtures/u9-indexeddb-browser.ts").then((fixture) => fixture.exerciseIndexedDb())')
  expect(result).toEqual({ mapId: 1, pixelsMatch: true, otherMaps: 0, unchanged: true, failed: true })
})

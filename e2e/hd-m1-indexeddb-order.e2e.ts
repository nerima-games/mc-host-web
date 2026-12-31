import { expect, test } from '@playwright/test'

import { E2E_DEV_BASE_URL } from '../playwright.config'

test('IndexedDB commits before the world lock is handed over', async ({ page }) => {
  await page.goto(`${E2E_DEV_BASE_URL}/`)
  const events = await page.evaluate('import("/test/fixtures/hd-m1-indexeddb-browser.ts").then((fixture) => fixture.observeWriteAndRelease())')
  expect(events).toEqual(['transaction-complete', 'write-resolved', 'release-requested', 'next-lock'])
})

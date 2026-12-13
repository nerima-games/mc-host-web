import { expect, test } from '@playwright/test'

// Proves the nightly job picks up its files by name. Delete this file when the
// first real nightly spec lands.
test('h4-n nightly wiring serves the built page', async ({ page }) => {
  const response = await page.goto('/')
  expect(response?.ok()).toBe(true)
  await expect(page.locator('canvas').first()).toBeAttached()
})

import { expect, test } from '@playwright/test'

// Proves the catalog job picks up its files by name. Delete this file when the
// first real catalog spec lands.
test('h4-n catalog wiring serves the built page', async ({ page }) => {
  const response = await page.goto('/')
  expect(response?.ok()).toBe(true)
  await expect(page.locator('canvas').first()).toBeAttached()
})

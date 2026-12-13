import { expect, test } from '@playwright/test'

test('title and canvas label do not contain trademarked names', { tag: '@audit:HW5/branding' }, async ({ page }, testInfo) => {
  await page.goto('/')
  await expect(page).toHaveTitle('ツミキの大地')
  await expect(page.locator('#game-canvas')).toHaveAttribute('aria-label', 'Game world')
  expect(await page.evaluate(() => window.__NERIMA_GAMES_QA__)).toBeUndefined()
  testInfo.annotations.push({ type: 'qa-state-changes', description: '0' })
})

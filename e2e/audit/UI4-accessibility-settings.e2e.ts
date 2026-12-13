import { expect, test } from '@playwright/test'

test('applies display and accessibility settings', { tag: '@audit:UI4/accessibility-settings' }, async ({ page }, testInfo) => {
  await page.goto('/')
  await page.locator('[data-menu-entry="settings"]').click()
  await page.locator('[data-ui-scale]').selectOption('1.25')
  await expect(page.locator('#title-screen')).toHaveCSS('zoom', '1.25')
  await page.locator('input[data-reduced-motion]').check()
  await expect(page.locator('html')).toHaveAttribute('data-reduced-motion', 'true')
  await page.locator('[data-color-vision]').selectOption('protanopia')
  await expect(page.locator('svg[data-mx-ui="color-vision-filters"] filter')).toHaveCount(3)
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-color-vision', 'protanopia')
  await page.locator('[data-show-fps]').check()
  await expect(page.locator('#fps-counter')).not.toHaveAttribute('hidden', '')
  expect(await page.evaluate(() => window.__NERIMA_GAMES_QA__)).toBeUndefined()
  testInfo.annotations.push({ type: 'qa-state-changes', description: '0' })
})

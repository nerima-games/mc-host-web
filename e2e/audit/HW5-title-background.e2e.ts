import { expect, test } from '@playwright/test'

test('the title draws a landscape over its sky', { tag: '@audit:HW5/title-background' }, async ({ page }, testInfo) => {
  await page.goto('/')
  const title = page.locator('[data-screen="S01"]')
  await expect(title).toHaveCSS('background-image', /linear-gradient/u)
  const hills = title.locator(':scope > [aria-hidden="true"]')
  await expect(hills).toHaveCount(1)
  await expect(hills).toHaveCSS('clip-path', /^polygon\(/u)
  await expect(hills).toHaveCSS('background-color', 'rgb(31, 58, 46)')
  const [area, screen] = [await hills.boundingBox(), await title.boundingBox()]
  expect(area?.width).toBe(screen?.width)
  expect(area?.height ?? 0).toBeGreaterThan(50)
  expect(await page.evaluate(() => window.__NERIMA_GAMES_QA__)).toBeUndefined()
  testInfo.annotations.push({ type: 'qa-state-changes', description: '0' })
})

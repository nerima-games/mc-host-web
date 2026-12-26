import { expect, test, type Page } from '@playwright/test'

import { readTargets, readTexts } from './catalog/exec/s17-text'
import { startGameSession } from './helpers/session'
import { titleSettingsButton } from './helpers/title'

/** docs/ux 00-foundations sections 7, 8 and 10. */
const expectReadable = async (page: Page, screen: string): Promise<void> => {
  const texts = await readTexts(page)
  const targets = await readTargets(page)
  expect(texts.length, screen).toBeGreaterThan(0)
  expect(targets.length, screen).toBeGreaterThan(0)
  expect.soft(texts.filter(({ contrast, px }) => contrast !== null && contrast < (px >= 24 ? 3 : 4.5)), `${screen}: faint text`).toEqual([])
  expect.soft(texts.filter(({ px, font }) => px < (/^["']?JetBrains Mono/.test(font) ? 11 : 12)), `${screen}: small text`).toEqual([])
  expect.soft(targets.filter(({ width, height }) => width < 44 || height < 44), `${screen}: small touch areas`).toEqual([])
}

test.describe('a phone held sideways', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 844, height: 390 } })

  test('the title, the settings and the game keep text readable and controls large enough to touch', async ({ page }, testInfo) => {
    await page.goto('/')
    await expect(titleSettingsButton(page)).toBeVisible()
    await expectReadable(page, 'title')
    await titleSettingsButton(page).click()
    await expect(page.locator('.settings-dialog')).toBeVisible()
    await expectReadable(page, 'settings')
    // Shows the controls below the bottom edge as well.
    const formHeight = await page.locator('#settings-root').evaluate((root) => root.scrollHeight)
    expect(formHeight).toBeGreaterThan(390)
    await page.setViewportSize({ width: 844, height: formHeight })
    await expectReadable(page, 'whole settings form')
    const heights = await page.locator('.settings-dialog').locator('button, select, input[type="range"], label').evaluateAll((controls) =>
      controls.filter((control) => control.checkVisibility()).map((control) => ({
        name: control.getAttribute('aria-label') ?? control.textContent?.trim(),
        height: control.getBoundingClientRect().height,
      })))
    expect.soft(heights.filter(({ height }) => height < 44), 'settings: short controls').toEqual([])
    await page.setViewportSize({ width: 844, height: 390 })
    await testInfo.attach('settings', { body: await page.screenshot(), contentType: 'image/png' })
    await startGameSession(page, 'readable-touch', 'peaceful')
    await expect.poll(async () => Number(await page.locator('body').getAttribute('data-frames'))).toBeGreaterThan(0)
    await expectReadable(page, 'game')
    await testInfo.attach('game', { body: await page.screenshot(), contentType: 'image/png' })
  })
})

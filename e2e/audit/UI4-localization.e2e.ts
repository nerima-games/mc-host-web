import { expect, test } from '@playwright/test'
import { titleSettingsButton } from '../helpers/title'

test('title and settings structure only; all screens and fonts are checked by S3-CAP and S3-FONT', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('html')).toHaveAttribute('lang', 'ja')
  await titleSettingsButton(page).click()
  const structure = () => page.evaluate(() => {
    const roots = [document.querySelector('#title-screen'), document.querySelector('#settings-root')]
    return roots.map((root) => Array.from(root!.querySelectorAll('*'), (element) => ({
      tag: element.tagName,
      role: element.getAttribute('role'),
      ui: element.getAttribute('data-mx-ui'),
    })))
  })
  const japanese = await structure()
  const japaneseTitle = await page.locator('#title-screen').innerText()
  await page.locator('[data-language]').selectOption('en')
  await expect(page.locator('html')).toHaveAttribute('lang', 'en')
  expect(await page.locator('#title-screen').innerText()).not.toBe(japaneseTitle)
  expect(await structure()).toEqual(japanese)
})

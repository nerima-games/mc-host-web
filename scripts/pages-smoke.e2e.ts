import { expect, test } from '@playwright/test'
import { createWorldFromTitle } from '../e2e/helpers/title'

test('Pages build starts a world under its base path', async ({ page }) => {
  await page.goto('/mc-host-web/')
  await expect(page.getByTestId('title-screen')).toBeVisible()
  await page.getByRole('region', { name: 'かんたん操作ガイド' }).getByRole('button', { name: '操作ガイドを閉じる' }).click()
  expect(await page.evaluate(() => localStorage.getItem('tsumiki-lands:quick-controls-dismissed'))).toBe('true')
  await createWorldFromTitle(page, { name: 'Pages smoke' })
  await expect(page).toHaveURL(/\/mc-host-web\/\?session=/u)
  await expect(page.getByTestId('game-shell')).toBeVisible()
  await page.getByTestId('btn-S04-start').click({ timeout: 30_000 })
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await expect.poll(async () => Number(await page.locator('body').getAttribute('data-frames')), { timeout: 30_000 }).toBeGreaterThan(30)
  const renderer = await page.locator('#game-canvas').evaluate((canvas: HTMLCanvasElement) => ({
    ownsCanvas: canvas.getContext('2d') === null,
    webgl2: canvas.getContext('webgl2') !== null,
  }))
  expect(renderer).toEqual({ ownsCanvas: true, webgl2: true })
  expect((await page.evaluate(() => indexedDB.databases())).map((db) => db.name)).toContain('tsumiki-lands')
})

test('Pages 404 links back to the game base', async ({ page }) => {
  const response = await page.goto('/mc-host-web/404.html')
  expect(response?.status()).toBe(200)
  await expect(page.getByRole('heading', { name: 'Page not found' })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Back to the game' })).toHaveAttribute('href', '/mc-host-web/')
  await page.getByRole('link', { name: 'Back to the game' }).click()
  await expect(page.getByTestId('title-screen')).toBeVisible()
})

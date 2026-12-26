import { expect, test, type Page } from '@playwright/test'

import { startGameSession } from './helpers/session'

const read = (page: Page) => page.evaluate(() => ({
  frames: Number(document.body.dataset['frames']),
  fps: Number(document.querySelector('#fps-value')?.textContent),
  at: performance.now(),
}))

const measure = async (page: Page, view: string): Promise<void> => {
  await startGameSession(page, `performance-${crypto.randomUUID()}`)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running', { timeout: 40_000 })
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-world-source', 'generated')
  await expect(page.locator('#fps-value[data-fps-source="mx-ui-frame-dt"]')).not.toHaveText('0', { timeout: 15_000 })
  await page.waitForTimeout(2_000)
  const samples = [await read(page)]
  for (let index = 0; index < 32; index += 1) {
    await page.waitForTimeout(250)
    samples.push(await read(page))
  }
  const [first, last] = [samples[0]!, samples.at(-1)!]
  console.log(`SEAMFPS ${JSON.stringify({
    render: process.env['SEAM_RENDER'],
    round: process.env['SEAM_ROUND'],
    project: test.info().project.name,
    view,
    measured: (last.frames - first.frames) / ((last.at - first.at) / 1_000),
    displayed: samples.reduce((total, { fps }) => total + fps, 0) / samples.length,
  })}`)
}

test('desktop 1280x720', async ({ page }) => {
  await measure(page, 'desktop')
})

test.describe('touch mobile 390x844', () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } })

  test('mobile', async ({ page }) => {
    await measure(page, 'mobile')
  })
})

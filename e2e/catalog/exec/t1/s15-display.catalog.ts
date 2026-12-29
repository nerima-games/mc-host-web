import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { expect, type Page } from '@playwright/test'

import { ensurePointerLock } from '../../../drivers/navigate'
import { approvedBaseline, compareImages, MAX_DIFFERENCE } from '../../../screens/compare'
import { test } from '../../cases/measured'
import { openScene } from '../save-fixture'
import { waitForWorld } from '../sky-scene'

const floor = Array.from({ length: 225 }, (_, index) => ({
  dimension: 'overworld' as const,
  at: { x: 1 + index % 15, y: 199, z: 1 + Math.floor(index / 15) },
  block: 'stone' as const,
}))

const approved = async (name: string, page: Page): Promise<void> => {
  const image = await page.screenshot()
  await test.info().attach(`${name}.png`, { body: image, contentType: 'image/png' })
  const directory = path.join('e2e', 'catalog', 'exec', 't1', 'baselines', 's15-display')
  const [baseline, approvals] = await Promise.all([`${name}.png`, 'approvals.json'].map((file) => readFile(path.join(directory, file)).catch(() => undefined)))
  const approval = baseline === undefined || approvals === undefined ? undefined : approvedBaseline(JSON.parse(approvals.toString('utf8')), name, baseline)
  expect.soft(approval, `${name}: no approved baseline`).toBeDefined()
  if (approval !== undefined && baseline !== undefined) expect.soft(compareImages(image, baseline).fraction).toBeLessThanOrEqual(MAX_DIFFERENCE)
}

for (const scenario of [
  { name: 'dpi-2', viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2 },
  { name: 'dpi-3', viewport: { width: 1280, height: 720 }, deviceScaleFactor: 3 },
  { name: 'ultrawide', viewport: { width: 1680, height: 720 }, deviceScaleFactor: 1 },
] as const) {
  test.describe(`Z-05 ${scenario.name}`, () => {
    test.use({ viewport: scenario.viewport, deviceScaleFactor: scenario.deviceScaleFactor })
    test('HUD and inventory fit the display', { tag: ['@catalog:t1/Z-05'] }, async ({ page }) => {
      await openScene(page, 'F01', {
        blocks: floor,
        state: { player: { feetPosition: { x: 8.5, y: 200, z: 8.5 }, yawRadians: 0, pitchRadians: 0 } },
      })
      await waitForWorld(page)
      const hud = page.locator('#hud-root')
      await expect(hud).toBeVisible()
      await expect(hud).toBeInViewport({ ratio: 0.99 })
      await approved(`Z-05-${scenario.name}-hud`, page)
      await ensurePointerLock(page)
      await page.keyboard.press('KeyE')
      const inventory = page.locator('#inventory-root > *').first()
      await expect(inventory).toBeVisible()
      await expect(inventory).toBeInViewport({ ratio: 0.99 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
      await approved(`Z-05-${scenario.name}-inventory`, page)
    })
  })
}

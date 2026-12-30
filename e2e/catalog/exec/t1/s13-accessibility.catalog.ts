import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { expect, type Page } from '@playwright/test'

import { ensurePointerLock } from '../../../drivers/navigate'
import { observe } from '../../../drivers/observe'
import { waitForSimulationProgress } from '../../../helpers/simulation-wait'
import { approvedBaseline, compareImages, MAX_DIFFERENCE } from '../../../screens/compare'
import { test } from '../../cases/measured'
import { openScene } from '../save-fixture'
import { waitForWorld } from '../sky-scene'

test.use({ viewport: { width: 640, height: 360 } })

const floor = Array.from({ length: 225 }, (_, index) => ({
  dimension: 'overworld' as const,
  at: { x: 1 + index % 15, y: 199, z: 1 + Math.floor(index / 15) },
  block: 'stone' as const,
}))

const settings = async (page: Page): Promise<void> => {
  await page.keyboard.press('Escape')
  await page.getByTestId('options-button').click()
  await expect(page.getByTestId('settings-root')).toBeVisible()
}

const resume = async (page: Page): Promise<void> => {
  await page.locator('[data-settings-close]').click()
  await page.getByTestId('resume-button').click()
  await expect(page.getByTestId('pause-overlay')).toBeHidden()
  await ensurePointerLock(page)
}

test('X-02 color correction and reduced motion apply in play', { tag: ['@catalog:t1/X-02'] }, async ({ page }) => {
  await openScene(page, 'F01', {
    blocks: floor,
    state: { player: { feetPosition: { x: 8.5, y: 200, z: 8.5 }, yawRadians: 0, pitchRadians: 0 } },
  })
  await waitForWorld(page)
  const canvas = page.locator('#game-canvas')
  await expect(canvas).toHaveAttribute('data-player-grounded', 'true')
  await ensurePointerLock(page)
  for (const correction of ['protanopia', 'deuteranopia', 'tritanopia'] as const) {
    await settings(page)
    await page.locator('select[data-color-vision]').selectOption(correction)
    await expect(page.locator('body')).toHaveAttribute('data-player-settings-persistence', 'saved')
    await resume(page)
    await expect(canvas).toHaveAttribute('data-color-vision', correction)
    await expect(canvas).toHaveCSS('filter', new RegExp(`url\\(.*${correction}.*\\)`))
    const name = `X-02-${correction}`
    const image = await canvas.screenshot()
    await test.info().attach(`${name}.png`, { body: image, contentType: 'image/png' })
    const directory = path.join('e2e', 'catalog', 'exec', 't1', 'baselines', 's13-accessibility')
    const [baseline, approvals] = await Promise.all([`${name}.png`, 'approvals.json'].map((file) => readFile(path.join(directory, file)).catch(() => undefined)))
    const approval = baseline === undefined || approvals === undefined ? undefined : approvedBaseline(JSON.parse(approvals.toString('utf8')), name, baseline)
    expect.soft(approval, `${name}: no approved baseline`).toBeDefined()
    if (approval !== undefined && baseline !== undefined) expect.soft(compareImages(image, baseline).fraction).toBeLessThanOrEqual(MAX_DIFFERENCE)
  }
  const walk = async (key: 'KeyW' | 'KeyS'): Promise<number> => {
    type Position = { readonly pose: { readonly feetPosition: { readonly x: number; readonly z: number } } }
    const start = (await observe<Position>(page, 'gameplay.snapshot')).pose.feetPosition
    await page.keyboard.down(key)
    try {
      await waitForSimulationProgress(page, async () => ({
        frames: Number(await page.locator('body').getAttribute('data-frames')),
        value: await observe<Position>(page, 'gameplay.snapshot'),
      }), ({ pose }) => Math.hypot(pose.feetPosition.x - start.x, pose.feetPosition.z - start.z) > 1, { description: 'the player walks a block' })
      return Number(await canvas.getAttribute('data-view-bobbing'))
    } finally {
      await page.keyboard.up(key)
    }
  }
  await settings(page)
  await page.locator('[data-reduced-motion]').selectOption('full')
  await page.locator('input[data-view-bobbing]').check()
  await resume(page)
  expect(await walk('KeyW'), 'walking sways the view').toBeGreaterThan(0.02)
  await settings(page)
  await page.locator('[data-reduced-motion]').selectOption('reduced')
  await resume(page)
  expect(await walk('KeyS'), 'reduced motion stops the sway').toBe(0)
})

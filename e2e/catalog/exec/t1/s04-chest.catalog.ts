import { expect, type Page } from '@playwright/test'

import { ensurePointerLock, lookAtPoint } from '../../../drivers/navigate'
import { test } from '../../cases/measured'
import { readSave } from '../read-save'
import { openScene } from '../save-fixture'
import { waitForWorld } from '../sky-scene'

const floor = Array.from({ length: 225 }, (_, index) => ({
  dimension: 'overworld' as const,
  at: { x: 1 + index % 15, y: 199, z: 1 + Math.floor(index / 15) },
  block: 'stone' as const,
}))

const click = async (page: Page): Promise<void> => {
  await page.mouse.down({ button: 'right' })
  await page.mouse.up({ button: 'right' })
}

for (const scenario of [{ adjacent: false, count: 27 }, { adjacent: true, count: 54 }] as const) {
  test(`G-07 ${scenario.count} slots in a ${scenario.adjacent ? 'double' : 'single'} chest`, { tag: ['@catalog:t1/G-07'] }, async ({ page }) => {
    await openScene(page, 'F01', {
      slots: scenario.adjacent ? [{ item: 'chest' }] : [],
      blocks: [...floor, { dimension: 'overworld', at: { x: 8, y: 200, z: 6 }, block: 'chest' }],
      state: { player: { feetPosition: { x: 9.5, y: 200, z: 8.5 }, yawRadians: 0, pitchRadians: 0 } },
    })
    await waitForWorld(page)
    await expect(page.locator('#game-canvas')).toHaveAttribute('data-player-grounded', 'true')
    await ensurePointerLock(page)
    if (scenario.adjacent) {
      await lookAtPoint(page, { x: 9.5, y: 199.99, z: 6.5 })
      await click(page)
      const saved = await readSave(page)
      expect(saved.blockAt('overworld', { x: 9, y: 200, z: 6 })).toMatchObject({ block: 'chest' })
    }
    await page.keyboard.press('Digit2')
    await lookAtPoint(page, { x: 8.5, y: 200.5, z: 6.5 })
    await click(page)
    const chest = page.locator('[data-mx-ui="chest-storage"]')
    await expect(chest).toBeVisible()
    await expect(chest.locator('[data-region="chest"] [data-interaction-slot]')).toHaveCount(scenario.count)
  })
}

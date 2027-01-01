import { expect, test } from '@playwright/test'
import { ensurePointerLock, lookAtPoint } from '../../../drivers/navigate'
import { openScene } from '../save-fixture'
import { waitForWorld } from '../sky-scene'

test('furnace inventory transfers a stack to the input', async ({ page }) => {
  const floor = Array.from({ length: 15 }, (_, x) => Array.from({ length: 15 }, (_, z) => ({
    dimension: 'overworld' as const, at: { x: x + 1, y: 199, z: z + 1 }, block: 'stone' as const,
  }))).flat()
  await openScene(page, 'F01', {
    slots: [{ item: 'dirt', count: 1 }, { item: 'raw_iron', count: 2 }],
    blocks: [...floor, { dimension: 'overworld', at: { x: 8, y: 200, z: 6 }, block: 'furnace' }],
    state: { player: { feetPosition: { x: 8.5, y: 200, z: 8.5 }, yawRadians: 0, pitchRadians: 0 } },
  })
  await waitForWorld(page)
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-player-grounded', 'true')
  await ensurePointerLock(page)
  await lookAtPoint(page, { x: 8.5, y: 200.5, z: 6.5 })
  await page.mouse.down({ button: 'right' })
  await page.mouse.up({ button: 'right' })
  const inventory = page.locator('#inventory-root')
  await expect(inventory).toHaveAttribute('aria-label', 'Furnace')
  const source = inventory.locator('[data-region="hotbar"] [data-slot-index="1"]')
  await expect(source).toBeEnabled()
  await source.click()
  await inventory.locator('[data-furnace-slot="input"]').click()
  await expect(inventory.locator('[data-furnace-slot="input"]')).toHaveAttribute('aria-label', /: 未精製の鉄、2 個$/)
  await expect(source).toHaveAttribute('aria-label', /空き/)
})

test('furnace inventory supports keyboard navigation and transfer', async ({ page }) => {
  const floor = Array.from({ length: 15 }, (_, x) => Array.from({ length: 15 }, (_, z) => ({
    dimension: 'overworld' as const, at: { x: x + 1, y: 199, z: z + 1 }, block: 'stone' as const,
  }))).flat()
  await openScene(page, 'F01', {
    slots: [{ item: 'dirt', count: 1 }, { item: 'raw_iron', count: 2 }],
    blocks: [...floor, { dimension: 'overworld', at: { x: 8, y: 200, z: 6 }, block: 'furnace' }],
    state: { player: { feetPosition: { x: 8.5, y: 200, z: 8.5 }, yawRadians: 0, pitchRadians: 0 } },
  })
  await waitForWorld(page)
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-player-grounded', 'true')
  await ensurePointerLock(page)
  await lookAtPoint(page, { x: 8.5, y: 200.5, z: 6.5 })
  await page.mouse.down({ button: 'right' })
  await page.mouse.up({ button: 'right' })
  const inventory = page.locator('#inventory-root')
  await expect(inventory).toHaveAttribute('aria-label', 'Furnace')
  const first = inventory.locator('[data-region="hotbar"] [data-slot-index="0"]')
  const source = inventory.locator('[data-region="hotbar"] [data-slot-index="1"]')
  for (let step = 0; step < 12 && !await first.evaluate((element) => element === document.activeElement); step += 1) {
    await page.keyboard.press('Tab')
  }
  await expect(first).toBeFocused()
  await page.keyboard.press('ArrowRight')
  await expect(source).toBeFocused()
  await expect(source.locator('[data-mx-ui="slot-tooltip"]')).toBeVisible()
  await page.keyboard.press('Enter')
  await expect(source).toHaveAttribute('aria-label', /空き/)
  const input = inventory.locator('[data-furnace-slot="input"]')
  for (let step = 0; step < 12 && !await input.evaluate((element) => element === document.activeElement); step += 1) {
    await page.keyboard.press('Tab')
  }
  await expect(input).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(input).toHaveAttribute('aria-label', /: 未精製の鉄、2 個$/)
})

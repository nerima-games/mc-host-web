import { expect, test } from '@playwright/test'

import { callQa } from './helpers/qa'
import { refusePointerLock, startGameSession } from './helpers/session'

type InventorySnapshot = {
  readonly inventory: { readonly slots: ReadonlyArray<{ readonly item: string; readonly count: number } | null> }
}

const heldCount = async (snapshot: Promise<InventorySnapshot>): Promise<number> =>
  (await snapshot).inventory.slots[0]?.count ?? 0

test('Q drops one held item and Control+Q drops the rest of the stack', async ({ page }) => {
  await refusePointerLock(page)
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  // The platform has no wall ahead, so a thrown item lands beyond pickup reach.
  const seed = async (): Promise<number> => {
    await callQa(page, 'gameplay.seedCreativePlacementEncounter')
    return heldCount(callQa<InventorySnapshot>(page, 'gameplay.seedSmokeGroundingEncounter'))
  }
  const held = () => heldCount(callQa<InventorySnapshot>(page, 'gameplay.snapshot'))
  expect(await seed()).toBe(2)
  await page.locator('#game-canvas').focus()

  await page.keyboard.press('KeyQ')
  await expect.poll(held).toBe(1)

  expect(await seed()).toBe(2)
  // Control stays down until the drop lands: the frame reads it when it reads Q.
  await page.keyboard.down('ControlLeft')
  await page.keyboard.press('KeyQ')
  await expect.poll(held).toBe(0)
  await page.keyboard.up('ControlLeft')
})

test('F5 cycles from first person to behind, in front, and back', async ({ page }) => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await callQa(page, 'gameplay.seedSmokeGroundingEncounter')
  const canvas = page.locator('#game-canvas')
  await canvas.click()
  const distance = async () => Number(await canvas.getAttribute('data-camera-distance'))

  await expect(canvas).toHaveAttribute('data-perspective', 'first')
  // Closing the inventory leaves the focus off the canvas, and sneaking holds Shift.
  const inventory = page.locator('#inventory-root')
  await page.keyboard.press('KeyE')
  await expect(inventory).toBeVisible()
  await page.keyboard.press('KeyE')
  await expect(inventory).toBeHidden()
  await page.keyboard.down('ShiftLeft')
  for (const view of ['third-back', 'third-front']) {
    await page.keyboard.press('F5')
    await expect(canvas).toHaveAttribute('data-perspective', view)
    await expect.poll(distance).toBeGreaterThan(1)
  }
  await page.keyboard.press('F5')
  await expect(canvas).toHaveAttribute('data-perspective', 'first')
  await expect.poll(distance).toBe(0)
  await page.keyboard.up('ShiftLeft')
})

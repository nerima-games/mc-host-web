import { expect, test, type Locator } from '@playwright/test'
import { callQa } from '../helpers/qa'
import { startGameSession } from '../helpers/session'
import { recordStateChanges, stateChangesOf } from '../helpers/world'

const ATLAS_SIZE_PX = 1536

const expectDrawnIcon = async (slot: Locator): Promise<void> => {
  const icon = slot.locator('[data-mx-ui="slot-icon"]')
  await expect(icon).toBeVisible()
  await expect.poll(() => icon.locator('img').evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(ATLAS_SIZE_PX)
}

test('occupied slots draw their item icon and empty slots draw none', { tag: '@audit:RN7/slot-icons' }, async ({ page }, testInfo) => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await callQa(page, 'gameplay.seedIronArmor')

  const hud = page.locator('#hud-root [data-mx-ui="hotbar"] [data-mx-ui="slot"]')
  await expectDrawnIcon(hud.nth(0))
  await expect(hud.nth(1).locator('[data-mx-ui="slot-icon"]')).toBeHidden()

  await page.keyboard.press('KeyE')
  const inventory = page.locator('#inventory-root')
  await expect(inventory).toBeVisible()
  await expectDrawnIcon(inventory.locator('[data-region="hotbar"] [data-mx-ui="slot"]').nth(0))
  const armour = inventory.locator('[data-region="armour"] [data-mx-ui="slot"]')
  await expect(armour).toHaveCount(4)
  for (let index = 0; index < 4; index += 1) await expectDrawnIcon(armour.nth(index))

  const offsets = await armour.locator('[data-mx-ui="slot-icon"] img').evaluateAll((images) =>
    images.map((image) => `${(image as HTMLImageElement).style.left},${(image as HTMLImageElement).style.top}`))
  expect(new Set(offsets).size).toBe(4)

  recordStateChanges(testInfo, await stateChangesOf(page))
})

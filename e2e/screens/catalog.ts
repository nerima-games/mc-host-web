import { expect, type Page } from '@playwright/test'

import { callQa } from '../helpers/qa'
import { startGameSession } from '../helpers/session'
import { dismissOnboarding, freezeScreen } from '../helpers/screens'

export type ScreenEntry = {
  readonly screen: `S${string}`
  readonly state: string
  readonly title: string
  readonly board: { readonly png: string; readonly tweaks: Readonly<Record<string, string | boolean>> }
  readonly spec: string
  readonly how: string
  readonly world: 'hidden' | 'shown'
  readonly touch?: true
  readonly arrange: (page: Page) => Promise<void>
}

export const SCREEN_CATALOG_COMPLETE = false

const startWorld = async (page: Page): Promise<void> => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await dismissOnboarding(page)
  // The loading screen stays up for a minimum time after boot and would cover the capture.
  await expect(page.locator('#loading-root [data-mx-ui="loading"]')).toBeHidden()
}

const grantPointerLock = (page: Page): Promise<void> => page.evaluate(() => {
  const canvas = document.querySelector<HTMLCanvasElement>('#game-canvas')
  if (canvas === null) throw new Error('missing game canvas')
  Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => canvas })
  document.dispatchEvent(new Event('pointerlockchange'))
})

// The cursor moves before the synthetic lock: a move made afterwards is read as a look delta.
const lockOnCanvas = async (page: Page): Promise<void> => {
  await page.locator('#game-canvas').hover()
  await grantPointerLock(page)
}

const useTargetedBlock = (page: Page): Promise<void> => page.locator('#game-canvas').click({ button: 'right' })

export const SCREEN_CATALOG: readonly ScreenEntry[] = [{
  screen: 'S08',
  state: 'default',
  title: 'S08 Inventory · default',
  board: { png: 'docs/ux/design/png/S08-Inventory.png', tweaks: {} },
  spec: 'docs/ux/20-screens-play.md#S08',
  how: 'Start a survival session and open the inventory.',
  world: 'hidden',
  arrange: async (page) => {
    await startGameSession(page)
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
    await dismissOnboarding(page)
    await page.keyboard.press('e')
    await expect(page.locator('body')).toHaveAttribute('data-inventory-open', 'true')
    await freezeScreen(page)
  },
}, {
  screen: 'S09',
  state: 'default',
  title: 'S09 Crafting table · default',
  board: { png: 'docs/ux/design/png/S09-CraftingTable.png', tweaks: {} },
  spec: 'docs/ux/20-screens-play.md#S09',
  how: 'Start a survival session and use a crafting table.',
  world: 'hidden',
  arrange: async (page) => {
    await startWorld(page)
    await callQa(page, 'gameplay.seedCraftingTableEncounter')
    await lockOnCanvas(page)
    await useTargetedBlock(page)
    await expect(page.locator('[data-screen="S09"]')).toBeVisible()
    await freezeScreen(page)
  },
}, {
  screen: 'S23',
  state: 'default',
  title: 'S23 Brewing stand · default',
  board: { png: 'docs/ux/design/png/S23-Brewing.png', tweaks: {} },
  spec: 'docs/ux/20-screens-play.md#S23',
  how: 'Start a survival session and use a brewing stand.',
  world: 'hidden',
  arrange: async (page) => {
    await startWorld(page)
    await callQa(page, 'gameplay.seedBrewingEncounter')
    await lockOnCanvas(page)
    await useTargetedBlock(page)
    await expect(page.locator('[data-screen="S23"]')).toBeVisible()
    await freezeScreen(page)
  },
}]

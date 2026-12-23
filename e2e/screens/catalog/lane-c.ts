import { expect } from '@playwright/test'

import { callQa } from '../../helpers/qa'
import { startGameSession } from '../../helpers/session'
import { dismissOnboarding, freezeScreen, lockOnCanvas, startWorld, useTargetedBlock } from '../../helpers/screens'
import type { ScreenEntry } from '../catalog'

export const LANE_C: readonly ScreenEntry[] = [{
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

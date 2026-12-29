import { blockIdOf, type BlockType } from '@nerima-games/mc-kernel'
import { expect, type Page } from '@playwright/test'
import { Option } from 'effect'

import { callQa } from '../../helpers/qa'
import { startGameSession } from '../../helpers/session'
import { startWorld as startCreativeWorld } from '../../helpers/world'
import { completeOnboardingBeforeStart, freezeScreen, lockOnCanvas, startWorld, useTargetedBlock } from '../../helpers/screens'
import type { ScreenEntry } from '../catalog'

const setBlock = async (page: Page, block: BlockType, x: number, y: number, z: number): Promise<void> => {
  const result = await page.evaluate((input) => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as {
      readonly dispatch: (namespace: string, operation: string, input: unknown) => Promise<unknown>
    }
    return qa.dispatch('world.debug', 'setBlock', input)
  }, { block, x, y, z })
  expect(result).toMatchObject({ _tag: 'Success', value: { _tag: 'Written' } })
}

/** Looks down at (8, 63, 8), the cell `gameplay.setPose` writes, and uses the block put there. */
const openPlacedBlock = async (page: Page, block: BlockType): Promise<void> => {
  await callQa(page, 'gameplay.setPose', Option.getOrThrow(blockIdOf(block)))
  await lockOnCanvas(page)
  await useTargetedBlock(page)
}

const containerEntry = (state: 'chest' | 'shulker', block: BlockType): ScreenEntry => ({
  screen: 'S17',
  state,
  title: `S17 Chest · ${state}`,
  board: { png: 'docs/ux/design/png/S17-Chest.png', tweaks: { kind: state } },
  spec: 'docs/ux/20-screens-play.md#S17',
  how: `Start a survival session and use a ${state === 'chest' ? 'chest' : 'shulker box'}.`,
  world: 'hidden',
  arrange: async (page) => {
    await startWorld(page)
    await openPlacedBlock(page, block)
    await expect(page.locator(`[data-screen="S17"][data-screen-state="${state}"]`)).toBeVisible()
    await freezeScreen(page)
  },
})

const machineBoard = (kind: 'hopper' | 'dispenser', powered: boolean): ScreenEntry['board'] =>
  ({ png: 'docs/ux/design/png/S31-HopperDispenser.png', tweaks: { kind, powered } })

const hopperEntry = (state: 'hopper' | 'hopperPowered'): ScreenEntry => ({
  screen: 'S31',
  state,
  title: `S31 Hopper and dispenser · ${state}`,
  board: machineBoard('hopper', state === 'hopperPowered'),
  spec: 'docs/ux/20-screens-play.md#S31',
  how: `Start a survival session and use a hopper above a chest${state === 'hopperPowered' ? ', beside a redstone torch' : ''}.`,
  world: 'hidden',
  arrange: async (page) => {
    await startWorld(page)
    await openPlacedBlock(page, 'hopper')
    await setBlock(page, 'chest', 8, 62, 8)
    if (state === 'hopperPowered') await setBlock(page, 'redstone_torch', 9, 63, 8)
    const screen = page.locator(`[data-screen="S31"][data-screen-state="${state}"]`)
    await expect(screen).toBeVisible()
    // The running hopper names its target once the redstone engine has reported it.
    if (state === 'hopper') await expect(screen).toContainText('チェスト')
    await freezeScreen(page)
  },
})

export const LANE_C: readonly ScreenEntry[] = [{
  screen: 'S08',
  state: 'default',
  title: 'S08 Inventory · default',
  board: { png: 'docs/ux/design/png/S08-Inventory.png', tweaks: {} },
  spec: 'docs/ux/20-screens-play.md#S08',
  how: 'Start a survival session and open the inventory.',
  world: 'hidden',
  arrange: async (page) => {
    await completeOnboardingBeforeStart(page)
    await startGameSession(page)
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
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
}, {
  screen: 'S10',
  state: 'default',
  title: 'S10 Furnace · default',
  board: { png: 'docs/ux/design/png/S10-Furnace.png', tweaks: {} },
  spec: 'docs/ux/20-screens-play.md#S10',
  how: 'Start a survival session and use a furnace.',
  world: 'hidden',
  arrange: async (page) => {
    await startWorld(page)
    await openPlacedBlock(page, 'furnace')
    await expect(page.locator('[data-screen="S10"]')).toBeVisible()
    await freezeScreen(page)
  },
},
containerEntry('chest', 'chest'),
containerEntry('shulker', 'shulker_box'),
{
  screen: 'S21',
  state: 'default',
  title: 'S21 Enchanting table · default',
  board: { png: 'docs/ux/design/png/S21-Enchanting.png', tweaks: {} },
  spec: 'docs/ux/20-screens-play.md#S21',
  how: 'Start a survival session and use an enchanting table with a damaged pickaxe and lapis lazuli.',
  world: 'hidden',
  arrange: async (page) => {
    await startWorld(page)
    await callQa(page, 'gameplay.seedItemUpgradeEncounter')
    await lockOnCanvas(page)
    await useTargetedBlock(page)
    await expect(page.locator('[data-screen="S21"]')).toBeVisible()
    await page.locator('[data-screen="S21"] [data-region="hotbar"] [data-slot-index="0"]').click({ modifiers: ['Shift'] })
    await page.locator('[data-screen="S21"] [data-region="hotbar"] [data-slot-index="1"]').click({ modifiers: ['Shift'] })
    await freezeScreen(page)
  },
}, {
  screen: 'S22',
  state: 'default',
  title: 'S22 Anvil · default',
  board: { png: 'docs/ux/design/png/S22-Anvil.png', tweaks: {} },
  spec: 'docs/ux/20-screens-play.md#S22',
  how: 'Start a survival session and use an anvil with a damaged pickaxe and an iron ingot.',
  world: 'hidden',
  arrange: async (page) => {
    await startWorld(page)
    await callQa(page, 'gameplay.seedItemUpgradeEncounter')
    await callQa(page, 'gameplay.switchItemUpgradeStationToAnvil')
    await lockOnCanvas(page)
    await useTargetedBlock(page)
    await expect(page.locator('[data-screen="S22"]')).toBeVisible()
    await page.locator('[data-screen="S22"] [data-region="hotbar"] [data-slot-index="0"]').click({ modifiers: ['Shift'] })
    await page.locator('[data-screen="S22"] [data-region="hotbar"] [data-slot-index="2"]').click({ modifiers: ['Shift'] })
    await freezeScreen(page)
  },
},
{
  screen: 'S27',
  state: 'default',
  title: 'S27 Creative inventory · default',
  board: { png: 'docs/ux/design/png/S27-CreativeInventory.png', tweaks: {} },
  spec: 'docs/ux/20-screens-play.md#S27',
  how: 'Start a creative session and open the inventory.',
  world: 'hidden',
  arrange: async (page) => {
    await completeOnboardingBeforeStart(page)
    await startCreativeWorld(page, 'screens-s27')
    await expect(page.locator('#loading-root [data-mx-ui="S04"]')).toBeHidden()
    await page.keyboard.press('e')
    await expect(page.locator('[data-screen="S27"]')).toBeVisible()
    await freezeScreen(page)
  },
},
hopperEntry('hopper'),
hopperEntry('hopperPowered'),
{
  screen: 'S31',
  state: 'dispenser',
  title: 'S31 Hopper and dispenser · dispenser',
  board: machineBoard('dispenser', false),
  spec: 'docs/ux/20-screens-play.md#S31',
  how: 'Start a survival session and use a dispenser.',
  world: 'hidden',
  arrange: async (page) => {
    await startWorld(page)
    await openPlacedBlock(page, 'dispenser')
    await expect(page.locator('[data-screen="S31"][data-screen-state="dispenser"]')).toBeVisible()
    await freezeScreen(page)
  },
}, {
  screen: 'S31',
  state: 'dispenserPowered',
  title: 'S31 Hopper and dispenser · dispenserPowered',
  board: machineBoard('dispenser', true),
  spec: 'docs/ux/20-screens-play.md#S31',
  how: 'Start a survival session, put an item into a dispenser and signal it with the screen still open.',
  world: 'hidden',
  arrange: async (page) => {
    await startWorld(page)
    // Leaves a pickaxe in the first hotbar slot.
    await callQa(page, 'gameplay.seedItemUpgradeEncounter')
    await openPlacedBlock(page, 'dispenser')
    const screen = page.locator('[data-screen="S31"]')
    await screen.locator('[data-region="player-hotbar"] [data-interaction-slot="0"]').click()
    await screen.locator('[data-region="chest"] [data-interaction-slot="0"]').click()
    await expect(screen.getByText('Moved 1 ダイヤモンドのつるはし')).toBeVisible()
    await setBlock(page, 'redstone_torch', 9, 63, 8)
    await expect(page.locator('[data-screen="S31"][data-screen-state="dispenserPowered"]')).toBeVisible()
    await freezeScreen(page)
  },
}]

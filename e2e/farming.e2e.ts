import { expect, type ConsoleMessage, type Page } from '@playwright/test'
import { catalogTags, test } from './catalog/cases/measured'

import { callQa, callQaWithFrames } from './helpers/qa'
import { clearDatabase } from './helpers/database'
import { startGameSession } from './helpers/session'
import { waitForSimulationProgress } from './helpers/simulation-wait'

const CATALOG_TAGS = catalogTags('farming')

const AIR_BLOCK_ID = 0
const FARMLAND_BLOCK_ID = 49
const POTATO_CROP_BLOCK_ID = 72
const POTATO_MATURITY_SECS = 480

type InventorySlot = { readonly item: string; readonly count: number } | null
type CropState = {
  readonly dimension: string
  readonly position: { readonly x: number; readonly y: number; readonly z: number }
  readonly crop: 'potato_crop'
  readonly growthSecs: number
}
type GameplaySnapshot = {
  readonly vitals: {
    readonly hungerPoints: number
    readonly maxHungerPoints: number
  }
  readonly inventory: { readonly slots: ReadonlyArray<InventorySlot> }
  readonly entities: ReadonlyArray<{
    readonly kind: string
    readonly item?: string
    readonly count?: number
  }>
  readonly itemUse: null | {
    readonly action?: 'HarvestPotato' | 'EatFood' | 'PlantCrop'
    readonly success: boolean
  }
  readonly farming: {
    readonly soilBlock: number | null
    readonly cropBlock: number | null
    readonly crops: ReadonlyArray<CropState>
    readonly cropStage: 'empty' | 'growing' | 'mature'
  }
  readonly persistence: { readonly formatVersion: number }
}

type PageFaults = {
  readonly consoleErrors: ReadonlyArray<string>
  readonly pageErrors: ReadonlyArray<string>
}

const watchForFaults = (page: Page): PageFaults => {
  const consoleErrors: Array<string> = []
  const pageErrors: Array<string> = []
  page.on('console', (message: ConsoleMessage) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error: Error) => pageErrors.push(`${error.name}: ${error.message}`))
  return { consoleErrors, pageErrors }
}

const snapshot = (page: Page): Promise<GameplaySnapshot> =>
  callQa(page, 'gameplay.snapshot')

const snapshotWithFrames = (page: Page): Promise<{ frames: number; value: GameplaySnapshot }> =>
  callQaWithFrames(page, 'gameplay.snapshot')

const inventoryCount = (current: GameplaySnapshot, item: string): number =>
  current.inventory.slots.reduce(
    (total, slot) => total + (slot?.item === item ? slot.count : 0),
    0,
  )

const groundCount = (current: GameplaySnapshot, item: string): number =>
  current.entities.reduce(
    (total, entity) => total + (
      entity.kind === 'dropped_item' && entity.item === item ? entity.count ?? 0 : 0
    ),
    0,
  )

const grantPointerLock = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    const gameCanvas = document.querySelector<HTMLCanvasElement>('#game-canvas')
    if (gameCanvas === null) throw new Error('missing game canvas')
    Object.defineProperty(document, 'pointerLockElement', {
      configurable: true,
      get: () => gameCanvas,
    })
    document.dispatchEvent(new Event('pointerlockchange'))
  })
}

test('matures, persists, harvests, eats, and replants potatoes', { tag: CATALOG_TAGS.concat('@ledger:survival/hunger') }, async ({ page }) => {
  const faults = watchForFaults(page)
  await clearDatabase(page)
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

  const seeded = await callQa<GameplaySnapshot>(page, 'gameplay.seedFarmingEncounter')
  expect(seeded.farming).toMatchObject({
    soilBlock: FARMLAND_BLOCK_ID,
    cropBlock: POTATO_CROP_BLOCK_ID,
    cropStage: 'growing',
  })

  // Crop growth accumulates growthSecs over simulated frames — see
  // waitForSimulationProgress.
  await waitForSimulationProgress(
    page,
    () => snapshotWithFrames(page),
    (current) => current.farming.cropStage === 'mature',
    { description: 'potato crop maturity' },
  )
  const mature = await snapshot(page)
  expect(mature.farming.crops).toHaveLength(1)
  expect(mature.farming.crops[0]?.growthSecs).toBe(POTATO_MATURITY_SECS)

  await callQa(page, 'persistence.flush')
  await expect(page.locator('body')).toHaveAttribute('data-session-persistence', 'saved')
  await page.reload()
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  const restored = await snapshot(page)
  expect(restored.persistence.formatVersion).toBe(24)
  expect(restored.farming.cropStage).toBe('mature')
  expect(restored.farming.crops[0]?.growthSecs).toBe(POTATO_MATURITY_SECS)

  const potatoesBeforeHarvest = inventoryCount(restored, 'potato')
  expect(groundCount(restored, 'potato')).toBe(0)
  // A mined block's drops land on the ground: https://minecraft.wiki/w/Item_(entity)
  // This pose is out of pickup reach, so they stay there to be counted.
  await callQa(page, 'gameplay.preparePotatoEating')
  const pendingHarvest = await callQa<GameplaySnapshot>(page, 'gameplay.harvestFarmingCrop')
  expect(pendingHarvest.farming.cropBlock).toBe(POTATO_CROP_BLOCK_ID)
  expect(pendingHarvest.farming.crops).toHaveLength(1)
  expect(inventoryCount(pendingHarvest, 'potato')).toBe(potatoesBeforeHarvest)
  // Harvesting, eating, and planting are each item-use actions that only
  // resolve once the frame loop processes them — see
  // waitForSimulationProgress.
  await waitForSimulationProgress(
    page,
    () => snapshotWithFrames(page),
    (current) => (
      current.itemUse?.action === 'HarvestPotato'
      && current.farming.cropBlock === AIR_BLOCK_ID
      && current.farming.crops.length === 0
      && groundCount(current, 'potato') > 0
    ),
    { description: 'harvest potato action' },
  )
  const harvested = await snapshot(page)
  const harvestYield = groundCount(harvested, 'potato')
  expect(harvestYield).toBeGreaterThanOrEqual(2)
  expect(harvestYield).toBeLessThanOrEqual(5)
  expect(inventoryCount(harvested, 'potato')).toBe(potatoesBeforeHarvest)

  await callQa(page, 'gameplay.returnToFarmingPlot')
  await waitForSimulationProgress(
    page,
    () => snapshotWithFrames(page),
    (current) => groundCount(current, 'potato') === 0,
    { description: 'pick up the harvested potatoes' },
  )
  const collected = await snapshot(page)
  expect(inventoryCount(collected, 'potato')).toBe(potatoesBeforeHarvest + harvestYield)

  await callQa(page, 'gameplay.preparePotatoEating')
  await waitForSimulationProgress(
    page,
    () => snapshotWithFrames(page),
    (current) => current.vitals.hungerPoints < collected.vitals.hungerPoints,
    { description: 'hunger drops' },
  )
  const hungry = await snapshot(page)
  const potatoesBeforeEating = inventoryCount(hungry, 'potato')
  await grantPointerLock(page)
  // Eating takes a held button, as long as the food's consume time.
  await page.locator('#game-canvas').hover()
  await page.mouse.down({ button: 'right' })
  await waitForSimulationProgress(
    page,
    () => snapshotWithFrames(page),
    (current) => (
      current.itemUse?.action === 'EatFood'
      && current.vitals.hungerPoints === hungry.vitals.hungerPoints + 1
      && inventoryCount(current, 'potato') === potatoesBeforeEating - 1
    ),
    { description: 'eat potato action' },
  )
  await page.mouse.up({ button: 'right' })
  expect(inventoryCount(await snapshot(page), 'potato')).toBeGreaterThan(1)

  await callQa(page, 'gameplay.returnToFarmingPlot')
  const potatoesBeforePlanting = inventoryCount(await snapshot(page), 'potato')
  await page.locator('#game-canvas').click({ button: 'right' })
  await waitForSimulationProgress(
    page,
    () => snapshotWithFrames(page),
    (current) => (
      current.itemUse?.action === 'PlantCrop'
      && current.farming.cropBlock === POTATO_CROP_BLOCK_ID
      && current.farming.crops.length === 1
      && inventoryCount(current, 'potato') === potatoesBeforePlanting - 1
    ),
    { description: 'plant potato action' },
  )

  expect(faults.pageErrors).toEqual([])
  expect(faults.consoleErrors).toEqual([])
})

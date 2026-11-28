import { expect, test, type Page } from '@playwright/test'

import { callQa, callQaWithFrames } from './helpers/qa'
import { regenerationHeals, type NutritionSnapshot } from './helpers/regeneration'
import { startGameSession } from './helpers/session'
import { waitForSimulationProgress } from './helpers/simulation-wait'

type EquipmentEntry = {
  readonly item: string
  readonly durability: { readonly current: number; readonly max: number } | null
}

type Equipment = {
  readonly head: EquipmentEntry | null
  readonly chest: EquipmentEntry | null
  readonly legs: EquipmentEntry | null
  readonly feet: EquipmentEntry | null
  readonly offhand: EquipmentEntry | null
}

type GameplaySnapshot = {
  readonly vitals: NutritionSnapshot & { readonly healthPoints: number }
  readonly inventory: { readonly equipment: Equipment }
}

const snapshot = (page: Page): Promise<GameplaySnapshot> =>
  callQa(page, 'gameplay.snapshot')

const snapshotWithFrames = (page: Page): Promise<{ frames: number; value: GameplaySnapshot }> =>
  callQaWithFrames(page, 'gameplay.snapshot')

const equipmentItems = (equipment: Equipment): Record<keyof Equipment, string | null> => ({
  head: equipment.head?.item ?? null,
  chest: equipment.chest?.item ?? null,
  legs: equipment.legs?.item ?? null,
  feet: equipment.feet?.item ?? null,
  offhand: equipment.offhand?.item ?? null,
})

test('equips armour and offhand, rejects invalid gear, persists, and applies armour', async ({
  page,
}) => {
  await startGameSession(page, 'equipment-ui')
  const body = page.locator('body')
  const inventory = page.locator('#inventory-root')
  await expect(body).toHaveAttribute('data-mc-compose-boot', 'running')
  await callQa(page, 'gameplay.seedIronArmor')

  await page.keyboard.press('KeyE')
  await expect(inventory).toBeVisible()
  const armour = inventory.locator('[data-region="armour"] [data-mx-ui="slot"]')
  const offhand = inventory.locator('[data-region="offhand"] [data-mx-ui="slot"]')
  const hotbar = inventory.locator('[data-region="hotbar"] [data-mx-ui="slot"]')
  await expect(armour).toHaveCount(4)
  await expect(offhand).toHaveCount(1)

  for (let index = 0; index < 4; index += 1) await armour.nth(index).click()
  await expect.poll(async () => equipmentItems((await snapshot(page)).inventory.equipment))
    .toEqual({ head: null, chest: null, legs: null, feet: null, offhand: null })

  await hotbar.nth(1).dragTo(armour.nth(1))
  await expect(body).toHaveAttribute('data-equipment-action', /rejected:.*cannot be equipped/i)
  expect(equipmentItems((await snapshot(page)).inventory.equipment).chest).toBeNull()

  await hotbar.nth(1).dragTo(armour.nth(0))
  await hotbar.nth(2).click({ modifiers: ['Shift'] })
  await hotbar.nth(3).dragTo(armour.nth(2))
  await hotbar.nth(4).click({ modifiers: ['Shift'] })
  await hotbar.nth(0).dragTo(offhand)
  await expect(body).toHaveAttribute('data-equipment-action', 'accepted')

  const expectedItems = {
    head: 'iron_helmet',
    chest: 'iron_chestplate',
    legs: 'iron_leggings',
    feet: 'iron_boots',
    offhand: 'iron_sword',
  }
  await expect.poll(async () => equipmentItems((await snapshot(page)).inventory.equipment))
    .toEqual(expectedItems)
  await expect(body).toHaveAttribute('data-session-persistence', /dirty|saved/)

  await callQa(page, 'persistence.flush')
  const savedEquipment = (await snapshot(page)).inventory.equipment
  await page.reload()
  await expect(body).toHaveAttribute('data-mc-compose-boot', 'running')
  const restoredEquipment = (await snapshot(page)).inventory.equipment
  expect(equipmentItems(restoredEquipment)).toEqual(expectedItems)
  expect(restoredEquipment).toEqual(savedEquipment)

  await callQa(page, 'gameplay.seedZombiePursuitEncounter')
  const armoredStart = await snapshot(page)
  // Zombie pursuit and contact damage need several simulated frames — see
  // waitForSimulationProgress.
  // The snapshot that first shows the hit is the one to measure: passive regeneration runs in
  // real time and heals the player again before a later read, so add back the heals that the
  // nutrition counters account for.
  const armoredHit = await waitForSimulationProgress(
    page,
    () => snapshotWithFrames(page),
    (current) => current.vitals.healthPoints < armoredStart.vitals.healthPoints,
    { description: 'armored zombie contact damage' },
  )
  const armoredDamage = armoredStart.vitals.healthPoints - armoredHit.vitals.healthPoints
    + regenerationHeals(armoredStart.vitals, armoredHit.vitals)
  // One zombie contact is 3 damage on normal difficulty. Full iron armour is 15 armour points
  // with no toughness, so the Java Edition formula gives
  // 3 * (1 - min(20, max(15 / 5, 15 - 4 * 3 / (0 + 8))) / 25) = 3 * (1 - 13.5 / 25) = 1.38.
  expect(armoredDamage).toBeCloseTo(1.38, 5)
  for (const slot of ['head', 'chest', 'legs', 'feet'] as const) {
    expect(armoredHit.inventory.equipment[slot]!.durability!.current)
      .toBeLessThan(armoredStart.inventory.equipment[slot]!.durability!.current)
  }

  await page.keyboard.press('KeyE')
  await expect(inventory).toBeVisible()
  for (let index = 0; index < 4; index += 1) await armour.nth(index).click()
  await expect.poll(async () => equipmentItems((await snapshot(page)).inventory.equipment))
    .toEqual({ ...expectedItems, head: null, chest: null, legs: null, feet: null })
  const unarmoredStart = await snapshot(page)
  const unarmoredHit = await waitForSimulationProgress(
    page,
    () => snapshotWithFrames(page),
    (current) => current.vitals.healthPoints < unarmoredStart.vitals.healthPoints,
    { description: 'unarmored zombie contact damage' },
  )
  const unarmoredDamage = unarmoredStart.vitals.healthPoints - unarmoredHit.vitals.healthPoints
    + regenerationHeals(unarmoredStart.vitals, unarmoredHit.vitals)
  expect(unarmoredDamage).toBeGreaterThan(armoredDamage)
})

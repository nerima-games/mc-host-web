import { expect, type Page } from '@playwright/test'

import { test } from './catalog/cases/measured'
import { callQa, callQaWithFrames } from './helpers/qa'
import { startGameSession } from './helpers/session'
import { waitForSimulationProgress } from './helpers/simulation-wait'

type GameplaySnapshot = Readonly<{
  dead: boolean
  shieldRaised: boolean
  shieldUseHeld: boolean
  environmentalContact: Readonly<{ simulationElapsedSecs: number }>
  vitals: Readonly<{ healthPoints: number }>
  inventory: Readonly<{
    slots: ReadonlyArray<Readonly<{ item: string; count: number }> | null>
    equipment: Readonly<{ offhand: Readonly<{ item: string; durability: Readonly<{ current: number; max: number }> | null }> | null }>
  }>
}>

// One zombie contact is 3 damage on normal difficulty. A raised shield blocks it and wears by the whole hit.
const FULL_HEALTH = 20
const CONTACT_DAMAGE = 3
const BLOCKED_DAMAGE = 0
const SHIELD_DURABILITY = 336
const SHIELD_DISABLED_SECS = 5
// Longer than a raise (one held-back tick, then five) and than the ten ticks of immunity after a hit.
const SETTLED_SECS = 1

const SCENE = 'gameplay.seedZombiePursuitEncounter'

const shieldDurability = (value: GameplaySnapshot): number | undefined =>
  value.inventory.equipment.offhand?.durability?.current

const waitForGameplay = (
  page: Page,
  predicate: (value: GameplaySnapshot) => boolean,
  description: string,
): Promise<GameplaySnapshot> =>
  waitForSimulationProgress(page, () => callQaWithFrames<GameplaySnapshot>(page, 'gameplay.snapshot'), predicate, { description })

const waitForFirstHit = (page: Page, before: GameplaySnapshot, description: string): Promise<GameplaySnapshot> =>
  waitForGameplay(page, (value) => value.vitals.healthPoints < before.vitals.healthPoints || shieldDurability(value) !== shieldDurability(before), description)

// Headless Chromium's SwiftShader backend cannot grant pointer lock. Model the
// granted state, then use real mouse input. Hover first: a pointer move after
// the grant would turn the view.
const takePointer = async (page: Page): Promise<void> => {
  await page.locator('#game-canvas').hover()
  await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('#game-canvas')
    if (canvas === null) throw new Error('missing game canvas')
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => canvas })
    document.dispatchEvent(new Event('pointerlockchange'))
  })
}

const startHoldingShield = async (page: Page): Promise<void> => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running', { timeout: 30_000 })
  await callQa(page, SCENE, 'shield')

  const inventory = page.locator('#inventory-root')
  await page.keyboard.press('KeyE')
  await expect(inventory).toBeVisible()
  await inventory.locator('[data-region="hotbar"] [data-mx-ui="slot"]').nth(0)
    .dragTo(inventory.locator('[data-region="offhand"] [data-mx-ui="slot"]'))
  await expect.poll(async () => (await callQa<GameplaySnapshot>(page, 'gameplay.snapshot')).inventory.equipment.offhand)
    .toMatchObject({ item: 'shield', durability: { current: SHIELD_DURABILITY, max: SHIELD_DURABILITY } })
  await page.keyboard.press('KeyE')
  await expect(inventory).toBeHidden()
  await takePointer(page)
}

const settle = async (page: Page): Promise<void> => {
  const { environmentalContact: { simulationElapsedSecs: start } } = await callQa<GameplaySnapshot>(page, 'gameplay.snapshot')
  await waitForGameplay(
    page,
    (value) => value.environmentalContact.simulationElapsedSecs >= start + SETTLED_SECS,
    'the shield and the last hit to settle',
  )
}

type Side = 'front' | 'behind'

/** What one hit costs the player and the shield. The scene restores full health but not the shield. */
const takeHit = async (page: Page, side: Side, description: string): Promise<Readonly<{ damage: number; wear: number }>> => {
  await settle(page)
  const before = await callQa<GameplaySnapshot>(page, SCENE, side)
  const after = await waitForFirstHit(page, before, description)
  await callQa(page, SCENE, 'clear')
  return {
    damage: FULL_HEALTH - after.vitals.healthPoints,
    wear: (shieldDurability(before) ?? Number.NaN) - (shieldDurability(after) ?? Number.NaN),
  }
}

const expectBlocked = (hit: Readonly<{ damage: number; wear: number }>): void => {
  expect(hit.damage).toBeCloseTo(BLOCKED_DAMAGE, 5)
  expect(hit.wear).toBe(CONTACT_DAMAGE)
}

const expectUnblocked = (hit: Readonly<{ damage: number; wear: number }>): void => {
  expect(hit.damage).toBeCloseTo(CONTACT_DAMAGE, 5)
  expect(hit.wear).toBe(0)
}

test('blocks a hit from the front while the use button is held', { tag: '@ledger:combat/shield' }, async ({ page }) => {
  await startHoldingShield(page)
  expectUnblocked(await takeHit(page, 'front', 'a hit with the shield lowered'))

  await page.mouse.down({ button: 'right' })
  expectBlocked(await takeHit(page, 'front', 'a hit on the raised shield'))

  await page.mouse.up({ button: 'right' })
  expectUnblocked(await takeHit(page, 'front', 'a hit after letting go'))
})

test('does not block a hit from behind', { tag: '@ledger:combat/shield' }, async ({ page }) => {
  await startHoldingShield(page)
  await page.mouse.down({ button: 'right' })
  expectUnblocked(await takeHit(page, 'behind', 'a hit from behind'))
  // The same press still covers the front, so the shield was up all along.
  expectBlocked(await takeHit(page, 'front', 'a hit from the front'))
  await page.mouse.up({ button: 'right' })
})

test('keeps the shield down while the button that placed a block is held', { tag: '@ledger:combat/shield' }, async ({ page }) => {
  await startHoldingShield(page)
  // Builds the corridor, whose far wall takes the block.
  expectUnblocked(await takeHit(page, 'front', 'a hit in the corridor'))

  await page.keyboard.press('Digit2')
  await page.mouse.down({ button: 'right' })
  await waitForGameplay(page, (value) => value.inventory.slots[1]?.count === 1, 'one of two stones placed')
  expectUnblocked(await takeHit(page, 'front', 'a hit while the placing click is held'))
  await page.mouse.up({ button: 'right' })

  await page.keyboard.press('Digit1')
  await page.mouse.down({ button: 'right' })
  expectBlocked(await takeHit(page, 'front', 'a hit after pressing again with an empty hand'))
  await page.mouse.up({ button: 'right' })
})

const lowersShield: ReadonlyArray<readonly [string, (page: Page) => Promise<void>]> = [
  ['opening a screen', async (page) => {
    await page.keyboard.press('KeyE')
    await expect(page.locator('#inventory-root')).toBeVisible()
  }],
  ['entering another dimension', async (page) => {
    await callQa(page, 'gameplay.enterNether')
  }],
]

for (const [name, interrupt] of lowersShield) {
  test(`${name} lowers the shield until the button is pressed again`, { tag: '@ledger:combat/shield' }, async ({ page }) => {
    await startHoldingShield(page)
    await page.mouse.down({ button: 'right' })
    expectBlocked(await takeHit(page, 'front', 'a hit on the raised shield'))

    await interrupt(page)
    // The scene respawns the player, which closes the screen and returns to the overworld.
    expectUnblocked(await takeHit(page, 'front', 'a hit with the button still held'))

    await page.mouse.up({ button: 'right' })
    await page.mouse.down({ button: 'right' })
    expectBlocked(await takeHit(page, 'front', 'a hit after pressing again'))
    await page.mouse.up({ button: 'right' })
  })
}

test('death lowers the shield until the button is pressed again', { tag: '@ledger:combat/shield' }, async ({ page }) => {
  await startHoldingShield(page)
  await page.mouse.down({ button: 'right' })
  expectBlocked(await takeHit(page, 'front', 'a hit on the raised shield'))
  await expect.poll(async () => (await callQa<GameplaySnapshot>(page, 'gameplay.snapshot')).shieldRaised).toBe(true)
  await expect.poll(async () => (await callQa<GameplaySnapshot>(page, 'gameplay.snapshot')).shieldUseHeld).toBe(true)

  for (let hit = 0; hit < 5; hit += 1) await callQa(page, 'gameplay.damage')
  await expect.poll(async () => (await callQa<GameplaySnapshot>(page, 'gameplay.snapshot')).dead).toBe(true)
  await expect.poll(async () => (await callQa<GameplaySnapshot>(page, 'gameplay.snapshot')).shieldRaised).toBe(false)
  await expect.poll(async () => (await callQa<GameplaySnapshot>(page, 'gameplay.snapshot')).shieldUseHeld).toBe(false)
  await callQa(page, 'gameplay.respawn')
  await callQa(page, SCENE, 'equip-shield')
  await takePointer(page)
  await expect.poll(async () => shieldDurability(await callQa<GameplaySnapshot>(page, 'gameplay.snapshot'))).toBe(SHIELD_DURABILITY)
  expectUnblocked(await takeHit(page, 'front', 'a hit after death while the button remains held'))

  expect((await callQa<GameplaySnapshot>(page, 'gameplay.snapshot')).inventory.slots[8]).toBeNull()
  await page.keyboard.press('Digit9')
  await page.mouse.up({ button: 'right' })
  await settle(page)
  await page.mouse.down({ button: 'right' })
  await expect.poll(async () => (await callQa<GameplaySnapshot>(page, 'gameplay.snapshot')).shieldRaised).toBe(true)
  expectBlocked(await takeHit(page, 'front', 'a hit after pressing again'))
  await page.mouse.up({ button: 'right' })
})

test('loses the shield for five seconds after blocking an axe', { tag: '@ledger:combat/shield' }, async ({ page }) => {
  await startHoldingShield(page)

  await page.mouse.down({ button: 'right' })
  await settle(page)
  const seeded = await callQa<GameplaySnapshot>(page, SCENE, 'axe')
  let beforeBlock = seeded
  const blocked = await waitForGameplay(page, (value) => {
    if (value.vitals.healthPoints < FULL_HEALTH || shieldDurability(value) !== shieldDurability(seeded)) return true
    beforeBlock = value
    return false
  }, 'the first axe hit on the raised shield')
  expect(FULL_HEALTH - blocked.vitals.healthPoints).toBeCloseTo(BLOCKED_DAMAGE, 5)
  expect(shieldDurability(blocked)).toBe(SHIELD_DURABILITY - CONTACT_DAMAGE)

  // Holding again does not bring the shield back before the five seconds are over.
  await page.mouse.up({ button: 'right' })
  await page.mouse.down({ button: 'right' })
  let lowestHealth = blocked.vitals.healthPoints
  const blockedAgain = await waitForGameplay(page, (value) => {
    if (shieldDurability(value) !== SHIELD_DURABILITY - CONTACT_DAMAGE) return true
    lowestHealth = Math.min(lowestHealth, value.vitals.healthPoints)
    return false
  }, 'the next hit on the shield')
  await page.mouse.up({ button: 'right' })

  expect(shieldDurability(blockedAgain)).toBe(SHIELD_DURABILITY - 2 * CONTACT_DAMAGE)
  expect(blockedAgain.environmentalContact.simulationElapsedSecs - beforeBlock.environmentalContact.simulationElapsedSecs)
    .toBeGreaterThanOrEqual(SHIELD_DISABLED_SECS)
  expect(blocked.vitals.healthPoints - lowestHealth).toBeGreaterThanOrEqual(2 * CONTACT_DAMAGE)
})

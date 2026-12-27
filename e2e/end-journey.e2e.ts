import { getDisplayName } from '@nerima-games/mc-kernel'
import { expect, type Locator, type Page } from '@playwright/test'
import { catalogTags, test } from './catalog/cases/measured'
import { Result } from 'effect'

import { callQa, callQaWithFrames } from './helpers/qa'
import { startGameSession } from './helpers/session'
import { waitForSimulationProgress } from './helpers/simulation-wait'
import { ticksBetween } from './helpers/ticks'

const CATALOG_TAGS = [...catalogTags('end-journey'), '@ledger:worldgen/end-dragon']

const EYES_REQUIRED = 13

// A sword attacks 1.6 times per second, so it is fully charged 12.5 ticks after a
// swing. Swinging early weakens the hit and restarts the charge, and a mob ignores an
// equal hit for 10 ticks after the last one: a diamond sword swung every 8 ticks needs
// 19 swings to kill an enderman, and 6 when every swing is charged.
const SWORD_CHARGE_TICKS = 13

type EntitySnapshot = {
  readonly id: string
  readonly kind: string
  readonly healthPoints: number
  readonly item?: string
}

type RenderedEntitySnapshot = {
  readonly id: string
  readonly kind: string
  readonly feetPosition: { readonly x: number; readonly y: number; readonly z: number }
}

type EndSnapshot = {
  readonly pose: {
    readonly feetPosition: { readonly x: number; readonly y: number; readonly z: number }
    readonly yawRadians: number
    readonly pitchRadians: number
  }
  readonly dimension: 'overworld' | 'nether' | 'end'
  readonly inventory: {
    readonly slots: ReadonlyArray<{ readonly item: string; readonly count: number } | null>
  }
  readonly vitals: { readonly totalExperience: number }
  readonly environmentalContact: { readonly simulationElapsedSecs: number }
  readonly fall: { readonly grounded: boolean }
  readonly entities: ReadonlyArray<EntitySnapshot>
  readonly renderedEntities: ReadonlyArray<RenderedEntitySnapshot>
  readonly eyesOfEnder: ReadonlyArray<{
    readonly id: string
    readonly position: { readonly x: number; readonly y: number; readonly z: number }
  }>
  readonly end: {
    readonly frames: ReadonlyArray<unknown>
    readonly portalComplete: boolean
    readonly dragon: { readonly phase: string; readonly health: number }
    readonly exitPortalMaterialized: boolean
    readonly dragonEggRewarded: boolean
  }
}

const snapshot = (page: Page): Promise<EndSnapshot> =>
  callQa(page, 'gameplay.snapshot')

const snapshotWithFrames = (page: Page): Promise<{ frames: number; value: EndSnapshot }> =>
  callQaWithFrames(page, 'gameplay.snapshot')

let lastSimulationWait = ''

const waitForEndSimulation = (
  page: Page,
  predicate: (value: EndSnapshot) => boolean,
  description: string,
): Promise<EndSnapshot> => {
  if (lastSimulationWait !== description) {
    console.log(`End journey simulation wait: ${description}`)
    lastSimulationWait = description
  }
  return test.step(description, () => waitForSimulationProgress(
    page,
    () => snapshotWithFrames(page),
    predicate,
    { description },
  ))
}

const grantPointerLock = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('#game-canvas')
    if (canvas === null) throw new Error('missing game canvas')
    Object.defineProperty(document, 'pointerLockElement', {
      configurable: true,
      get: () => canvas,
    })
    document.dispatchEvent(new Event('pointerlockchange'))
  })
}

const itemCount = (current: EndSnapshot, item: string): number =>
  current.inventory.slots.reduce(
    (total, slot) => total + (slot?.item === item ? slot.count : 0),
    0,
  )

const inventoryItemSlot = (inventory: Locator, item: string): Locator => {
  const displayName = Result.getOrThrow(getDisplayName({ kind: 'item', id: item, language: 'ja' }))
  return inventory.locator(
    `[data-region="hotbar"] [data-mx-ui="slot"][aria-label*=": ${displayName}、"], `
    + `[data-region="main"] [data-mx-ui="slot"][aria-label*=": ${displayName}、"]`,
  ).first()
}

const selectedSlotIndex = async (hotbar: Locator): Promise<number> =>
  hotbar.locator('[data-mx-ui="slot"]').evaluateAll((slots) =>
    slots.findIndex((slot) => slot.hasAttribute('data-selected')),
  )

const selectHotbarItem = async (page: Page, item: string): Promise<void> => {
  const slotIndex = (await snapshot(page)).inventory.slots
    .slice(0, 9)
    .findIndex((slot) => slot?.item === item)
  expect(slotIndex, `${item} must be in the hotbar`).toBeGreaterThanOrEqual(0)
  await page.keyboard.press(`Digit${String(slotIndex + 1)}`)
  await expect.poll(() => (
    selectedSlotIndex(page.locator('#hud-root [data-mx-ui="hotbar"]'))
  )).toBe(slotIndex)
}

const combatClick = (page: Page, canvas: Locator): (() => Promise<void>) => {
  let center: { x: number; y: number } | undefined
  return async () => {
    if (center === undefined) {
      await canvas.click({ delay: 50 })
      const box = await canvas.boundingBox()
      if (box === null) throw new Error('game canvas is not visible')
      center = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
      return
    }
    await page.mouse.click(center.x, center.y, { delay: 50 })
  }
}

/** Returns the snapshot that showed the full charge. */
const waitForSwordCharge = async (page: Page): Promise<EndSnapshot> => {
  const swungAtSecs = (await snapshot(page)).environmentalContact.simulationElapsedSecs
  return waitForEndSimulation(
    page,
    (current) => (
      ticksBetween(swungAtSecs, current.environmentalContact.simulationElapsedSecs) >= SWORD_CHARGE_TICKS
    ),
    'sword charge',
  )
}

const aimDragonFromGround = async (page: Page): Promise<void> => {
  await callQa(page, 'gameplay.prepareEndDragonAttack')
  let previous: EndSnapshot | undefined
  await waitForEndSimulation(page, (current) => {
    const before = previous
    previous = current
    return current.fall.grounded && before?.fall.grounded === true
      && current.environmentalContact.simulationElapsedSecs > before.environmentalContact.simulationElapsedSecs
      && current.pose.feetPosition.x === before.pose.feetPosition.x
      && current.pose.feetPosition.y === before.pose.feetPosition.y
      && current.pose.feetPosition.z === before.pose.feetPosition.z
  }, 'player lands and stands still before aiming at the dragon')
  await callQa(page, 'gameplay.aimEndDragon')
}

const failOnDeath = async (page: Page, work: () => Promise<void>): Promise<void> => {
  let finished = false
  const died = page.locator('#hud-root [data-mx-ui="death"]')
    .waitFor({ state: 'visible', timeout: 0 })
    .then(() => {
      if (!finished) throw new Error('the player died while crafting')
    })
  // A player who survives leaves the wait pending until the page closes.
  died.catch(() => {})
  try {
    await Promise.race([work(), died])
  } finally {
    finished = true
  }
}

const collectMobDrop = async (
  page: Page,
  canvas: Locator,
  mob: 'enderman' | 'blaze',
  item: 'ender_pearl' | 'blaze_rod',
  required: number,
): Promise<void> => {
  const command = mob === 'enderman'
    ? 'gameplay.spawnFullHealthEnderman'
    : 'gameplay.spawnFullHealthBlaze'
  const maximumHealth = mob === 'enderman' ? 40 : 20
  const maximumAttacks = mob === 'enderman' ? 18 : 10
  const click = combatClick(page, canvas)

  for (let encounter = 0; encounter < required * 8; encounter += 1) {
    if (itemCount(await snapshot(page), item) >= required) return

    const encounterSnapshot = await callQa<EndSnapshot>(page, command)
    const experienceBeforeKill = encounterSnapshot.vitals.totalExperience
    // The command despawns every entity of this kind and then spawns one in the
    // same frame operation, so the returned snapshot holds exactly the seeded
    // mob. Naturally spawned mobs of the same kind appear later and are never
    // the mob this encounter has to kill, so track the seeded id, not the kind.
    const seededMobs = encounterSnapshot.entities.filter((entity) => entity.kind === mob)
    const [seededMob] = seededMobs
    if (seededMob === undefined || seededMobs.length !== 1) {
      throw new Error(`${command} must leave exactly one ${mob}; found ${String(seededMobs.length)}`)
    }
    const seededMobId = seededMob.id
    const holdsSeededMob = (current: EndSnapshot): boolean => (
      current.entities.some((entity) => entity.id === seededMobId)
    )
    await expect.poll(async () => (
      (await snapshot(page)).entities.find((entity) => entity.id === seededMobId)?.healthPoints
    )).toBe(maximumHealth)

    for (let attack = 0; attack < maximumAttacks; attack += 1) {
      // Natural mobs of this kind keep `targetNearestHostile` from ever
      // reporting "no hostile found", so the seeded mob's own presence ends the
      // attack loop. The seeded mob is the nearest hostile (spawned 3 blocks
      // away, natural spawns need 24+), so the command keeps aiming at it while
      // it lives. Once it is dead the command moves the player to a natural mob,
      // often in a dark cave whose other mobs can kill the player, so the
      // snapshot that ends the charge is checked before aiming again.
      let targeted: EndSnapshot
      try {
        targeted = await callQa<EndSnapshot>(page, 'gameplay.targetNearestHostile')
      } catch (error) {
        if (error instanceof Error && error.message.includes('no hostile found')) break
        throw error
      }
      if (!holdsSeededMob(targeted)) break
      await click()
      if (!holdsSeededMob(await waitForSwordCharge(page))) break
    }
    await expect.poll(async () => holdsSeededMob(await snapshot(page))).toBe(false)
    // Experience is drained after mob drops in the host frame, so this is the
    // settlement barrier before checking whether this encounter produced loot.
    await expect.poll(async () => (
      (await snapshot(page)).vitals.totalExperience
    )).toBeGreaterThan(experienceBeforeKill)

    const beforePickup = itemCount(await snapshot(page), item)
    if ((await snapshot(page)).entities.some((entity) => entity.kind === 'dropped_item' && entity.item === item)) {
      await callQa(page, 'gameplay.targetNearestDroppedItem')
      await expect.poll(async () => itemCount(await snapshot(page), item)).toBeGreaterThan(beforePickup)
    }
  }

  const collected = itemCount(await snapshot(page), item)
  throw new Error(
    `failed to collect ${String(required)} ${item} from ${String(required * 8)} full-health ${mob} encounters; collected ${String(collected)}`,
  )
}

test('completes and persists a survival End journey without progression-state seeds', { tag: CATALOG_TAGS }, async ({ page }) => {
  test.setTimeout(600_000)
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

  const canvas = page.locator('#game-canvas')
  const inventory = page.locator('#inventory-root')
  const craftingCells = inventory.locator('[data-region="crafting-grid"] [data-mx-ui="slot"]')
  const output = inventory.locator('[data-mx-ui="crafting-output"]')
  await grantPointerLock(page)

  await collectMobDrop(page, canvas, 'enderman', 'ender_pearl', EYES_REQUIRED)
  const rodsRequired = Math.ceil(EYES_REQUIRED / 2)
  await collectMobDrop(page, canvas, 'blaze', 'blaze_rod', rodsRequired)

  await callQa(page, 'gameplay.enterCraftingRefuge')
  await failOnDeath(page, async () => {
    await page.keyboard.press('KeyE')
    for (let crafted = 0; crafted < rodsRequired; crafted += 1) {
      await inventoryItemSlot(inventory, 'blaze_rod').click()
      await craftingCells.nth(0).click()
      await expect(output).toHaveAttribute('aria-label', 'クラフト結果: ブレイズパウダー、2 個')
      await output.click()
    }
    await expect.poll(async () => itemCount(await snapshot(page), 'blaze_powder')).toBeGreaterThanOrEqual(EYES_REQUIRED)
    for (let crafted = 0; crafted < EYES_REQUIRED; crafted += 1) {
      await inventoryItemSlot(inventory, 'ender_pearl').click()
      await craftingCells.nth(0).click()
      await inventoryItemSlot(inventory, 'blaze_powder').click()
      await craftingCells.nth(1).click()
      await expect(output).toHaveAttribute('aria-label', 'クラフト結果: エンダーの目、1 個')
      await output.click()
    }
    await expect.poll(async () => itemCount(await snapshot(page), 'eye_of_ender')).toBe(EYES_REQUIRED)
  })

  await page.keyboard.press('KeyE')
  await expect(inventory).toBeHidden()
  await callQa(page, 'gameplay.leaveCraftingRefuge')
  await selectHotbarItem(page, 'eye_of_ender')
  await canvas.hover()
  await grantPointerLock(page)
  await callQa(page, 'gameplay.forceNextEyeOfEnderDrop')
  await canvas.click({ button: 'right' })
  await expect(canvas).toHaveAttribute('data-stronghold-direction', /.+/)
  await expect.poll(async () => itemCount(await snapshot(page), 'eye_of_ender')).toBe(EYES_REQUIRED - 1)
  await expect.poll(async () => (await snapshot(page)).eyesOfEnder.length).toBe(1)
  const thrownEye = (await snapshot(page)).eyesOfEnder[0]
  expect(thrownEye).toBeDefined()
  const renderedEyeId = `projectile:${thrownEye?.id ?? ''}`
  // The eye of ender is a moving projectile, so its position and the rendered
  // entity's feetPosition must come from the SAME snapshot call. Comparing
  // against `thrownEye.position` captured above would race the projectile's
  // own motion across the two async page.evaluate round-trips.
  const atThrow = await snapshot(page)
  expect(atThrow.renderedEntities.find((entity) => entity.id === renderedEyeId))
    .toMatchObject({
      kind: 'eye_of_ender',
      feetPosition: atThrow.eyesOfEnder.find((eye) => eye.id === thrownEye?.id)?.position,
    })
  await expect.poll(async () => {
    const current = await snapshot(page)
    const position = current.eyesOfEnder.find((eye) => eye.id === thrownEye?.id)?.position
    const rendered = current.renderedEntities.find((entity) => entity.id === renderedEyeId)
    return position !== undefined
      && rendered?.feetPosition.x === position.x
      && rendered.feetPosition.y === position.y
      && rendered.feetPosition.z === position.z
      && (position.x !== thrownEye?.position.x || position.z !== thrownEye.position.z)
  }).toBe(true)
  // The eye's flight is real, frame-by-frame motion — confirmed by the poll
  // just above — so its completion is gated on simulated time, not
  // wall-clock time. See waitForSimulationProgress.
  await waitForEndSimulation(
    page,
    (snap) => snap.eyesOfEnder.length === 0,
    'eye of ender flight completion (first throw)',
  )
  await expect.poll(async () => (
    (await snapshot(page)).entities.some((entity) => (
      entity.kind === 'dropped_item' && entity.item === 'eye_of_ender'
    ))
  )).toBe(true)
  await callQa(page, 'gameplay.targetNearestDroppedItem')
  await expect.poll(async () => itemCount(await snapshot(page), 'eye_of_ender'))
    .toBe(EYES_REQUIRED)
  await expect.poll(async () => (
    (await snapshot(page)).entities.some((entity) => (
      entity.kind === 'dropped_item' && entity.item === 'eye_of_ender'
    ))
  )).toBe(false)

  await callQa(page, 'gameplay.forceNextEyeOfEnderBreak')
  await canvas.click({ button: 'right' })
  await expect.poll(async () => itemCount(await snapshot(page), 'eye_of_ender'))
    .toBe(EYES_REQUIRED - 1)
  await expect.poll(async () => (await snapshot(page)).eyesOfEnder.length).toBe(1)
  // Same simulated-time-gated flight-completion wait as the first eye launch.
  await waitForEndSimulation(
    page,
    (snap) => snap.eyesOfEnder.length === 0,
    'eye of ender flight completion (second throw)',
  )
  expect((await snapshot(page)).entities.some((entity) => (
    entity.kind === 'dropped_item' && entity.item === 'eye_of_ender'
  ))).toBe(false)

  for (let frame = 0; frame < 12; frame += 1) {
    if ((await snapshot(page)).end.portalComplete) break
    const eyesBeforeInsert = itemCount(await snapshot(page), 'eye_of_ender')
    const targeted = await callQa<EndSnapshot>(page, 'gameplay.targetNearestStrongholdFrame')
    await expect.poll(async () => {
      const pose = (await snapshot(page)).pose
      return {
        x: pose.feetPosition.x,
        z: pose.feetPosition.z,
        pitchRadians: pose.pitchRadians,
        yawRadians: pose.yawRadians,
      }
    }).toEqual({
      x: targeted.pose.feetPosition.x,
      z: targeted.pose.feetPosition.z,
      pitchRadians: targeted.pose.pitchRadians,
      yawRadians: targeted.pose.yawRadians,
    })
    await expect.poll(async () => (await snapshot(page)).pose.feetPosition.y)
      .toBeGreaterThanOrEqual(targeted.pose.feetPosition.y - 1)
    await canvas.click({ button: 'right' })
    await expect.poll(async () => itemCount(await snapshot(page), 'eye_of_ender'))
      .toBe(eyesBeforeInsert - 1)
  }
  await expect.poll(async () => (await snapshot(page)).end.portalComplete).toBe(true)
  await expect(canvas).toHaveAttribute('data-end-portal-progress', '12')

  await callQa(page, 'gameplay.targetCompletedEndPortal')
  await canvas.click({ button: 'right' })
  await expect.poll(async () => (await snapshot(page)).dimension).toBe('end')
  expect((await snapshot(page)).end.dragon.health).toBe(200)
  await selectHotbarItem(page, 'diamond_sword')
  const experienceBeforeDragon = (await snapshot(page)).vitals.totalExperience
  const clickDragon = combatClick(page, canvas)

  await clickDragon() // The first call focuses the canvas and records its center; it does not attack.
  const dragonHitsBefore = Number(await canvas.getAttribute('data-end-dragon-hit-count') ?? '0')
  await aimDragonFromGround(page)
  await clickDragon()
  let dragonHealthAfterHit: number
  try {
    await expect.poll(async () => Number(await canvas.getAttribute('data-end-dragon-hit-count') ?? '0'))
      .toBeGreaterThan(dragonHitsBefore)
    const hitHealth = await canvas.getAttribute('data-end-dragon-hit-health')
    expect(hitHealth).not.toBeNull()
    dragonHealthAfterHit = Number(hitHealth)
    expect(dragonHealthAfterHit).toBeLessThan(200)
  } catch (error) {
    const hitsAfter = Number(await canvas.getAttribute('data-end-dragon-hit-count') ?? '0')
    const hitHealth = await canvas.getAttribute('data-end-dragon-hit-health')
    const current = await snapshot(page)
    throw new Error(`dragon attack failed: ${JSON.stringify({ hitsBefore: dragonHitsBefore, hitsAfter, hitHealth, dragon: current.end.dragon, pose: current.pose, fall: current.fall })}; ${String(error)}`, { cause: error })
  }
  await waitForEndSimulation(
    page,
    (current) => current.end.dragon.health > dragonHealthAfterHit,
    'end crystal heals the damaged dragon',
  )

  for (let attack = 0; attack < 240; attack += 1) {
    if ((await snapshot(page)).end.dragon.health === 0) break
    await aimDragonFromGround(page)
    await clickDragon()
  }
  // The kill loop above stops as soon as health reads 0, but the exit
  // portal materializing, the egg drop, and the experience award are
  // follow-on effects the simulation applies on a later tick — the same
  // shape as a mob's death-drop entity lagging its health hitting zero (see
  // survival-combat.e2e.ts). A bare expect.poll here falls back to
  // Playwright's default 5s real-time budget for what is actually a
  // simulation-gated settle.
  await waitForEndSimulation(
    page,
    (current) => (
      current.end.dragon.phase === 'dead'
      && current.end.dragon.health === 0
      && current.end.exitPortalMaterialized
      && current.end.dragonEggRewarded
      && current.vitals.totalExperience === experienceBeforeDragon + 12_000
    ),
    'end dragon death settles (exit portal, egg, experience)',
  )

  await expect.poll(async () => (
    (await snapshot(page)).entities.some((entity) => entity.kind === 'dropped_item' && entity.item === 'dragon_egg')
  )).toBe(true)
  await callQa(page, 'gameplay.targetNearestDroppedItem')
  await expect.poll(async () => itemCount(await snapshot(page), 'dragon_egg')).toBe(1)

  await callQa(page, 'gameplay.clearEndDragonAttackFloor')
  const beforeReload = await snapshot(page)
  await callQa(page, 'persistence.flush')
  await page.reload()
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  const restored = await snapshot(page)
  expect(restored.dimension).toBe('end')
  expect(restored.end).toEqual(beforeReload.end)
  expect(restored.vitals.totalExperience).toBe(experienceBeforeDragon + 12_000)
  expect(itemCount(restored, 'dragon_egg')).toBe(1)

  await callQa(page, 'gameplay.targetEndExitPortal')
  await canvas.click({ button: 'right' })
  // The dimension transition streams chunks into the overworld over several
  // simulated frames — gated the same way as the eye-of-ender flight above.
  await waitForEndSimulation(
    page,
    (snap) => snap.dimension === 'overworld',
    'end exit portal dimension transition',
  )
})

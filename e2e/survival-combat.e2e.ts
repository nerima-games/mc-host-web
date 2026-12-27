import { blockIdOf, itemComponents, type ItemComponents } from '@nerima-games/mc-kernel'
import { SATURATED_REGEN_TICK_SECS } from '@nerima-games/mc-sim'
import { expect, type ConsoleMessage, type Locator, type Page } from '@playwright/test'
import { catalogTags, test } from './catalog/cases/measured'
import { Option, Result } from 'effect'

import { callQa, callQaWithFrames } from './helpers/qa'
import { regenerationHeals, type NutritionSnapshot } from './helpers/regeneration'
import { startGameSession } from './helpers/session'
import { waitForSimulationProgress } from './helpers/simulation-wait'

const CATALOG_TAGS = catalogTags('survival-combat')

type Position = { readonly x: number; readonly y: number; readonly z: number }
type Pose = {
  readonly feetPosition: Position
  readonly yawRadians: number
  readonly pitchRadians: number
}
type EntitySnapshot = {
  readonly id: string
  readonly kind: string
  readonly feetPosition: Position
  readonly healthPoints: number
  readonly behaviour?: unknown
  readonly item?: string
  readonly count?: number
}
type RenderedEntitySnapshot = {
  readonly id: string
  readonly kind: string
  readonly feetPosition: Position
  readonly category?: 'hostile' | 'item'
}
type EquipmentSnapshotEntry = {
  readonly item: string
  readonly count: number
  readonly durability: {
    readonly current: number
    readonly max: number
  } | null
}
type GameplaySnapshot = {
  readonly environmentalContact: {
    readonly simulationElapsedSecs: number
    readonly lastDamageElapsedSecs: number | null
    readonly cells: ReadonlyArray<{ readonly block: string; readonly contactDamage: number }>
  }
  readonly dimension: 'overworld' | 'nether' | 'end'
  readonly pose: Pose
  readonly vitals: NutritionSnapshot & {
    readonly healthPoints: number
    readonly maxHealthPoints: number
    readonly maxHungerPoints: number
    readonly lastDamageCause?: string
  }
  readonly dead: boolean
  readonly inventory: {
    readonly slots: ReadonlyArray<{
      readonly item: string
      readonly count: number
      readonly components: ItemComponents
    } | null>
    readonly durability: ReadonlyArray<{
      readonly current: number
      readonly max: number
    } | null>
    readonly equipment: {
      readonly head: EquipmentSnapshotEntry | null
      readonly chest: EquipmentSnapshotEntry | null
      readonly legs: EquipmentSnapshotEntry | null
      readonly feet: EquipmentSnapshotEntry | null
      readonly offhand: EquipmentSnapshotEntry | null
    }
  }
  readonly entityCount: number
  readonly mobDrops: ReadonlyArray<{ readonly source: string; readonly item: string; readonly count: number }>
  readonly entities: ReadonlyArray<EntitySnapshot>
  readonly renderedEntities: ReadonlyArray<RenderedEntitySnapshot>
  readonly itemUse: {
    readonly requestId: string
    readonly heldItem: 'fire_charge' | 'flint_and_steel'
    readonly success: boolean
    readonly outcome: {
      readonly _tag: 'Fire' | 'Portal'
      readonly outcome: { readonly _tag: string; readonly position?: Position }
    }
    readonly ignitedBlock?: number | null
  } | null
  readonly ignitionTarget: {
    readonly position: Position
    readonly reading: string
    readonly block: number | null
  }
  readonly activePortal: {
    readonly interiorBlock: number
  } | null
  readonly portals: ReadonlyArray<{
    readonly dimension: 'overworld' | 'nether' | 'end'
    readonly position: Position
  }>
  readonly target: {
    readonly reading: string
    readonly block: number | null
  }
}

type PageFaults = {
  readonly consoleErrors: ReadonlyArray<string>
  readonly pageErrors: ReadonlyArray<string>
}

type AudioSnapshot = {
  readonly cueIds: ReadonlyArray<string>
  readonly captions: ReadonlyArray<{
    readonly cueId: string
    readonly reason: string
  }>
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

const selectedSlotIndex = async (hotbar: Locator): Promise<number> =>
  hotbar.locator('[data-mx-ui="slot"]').evaluateAll((slots) =>
    slots.findIndex((slot) => slot.hasAttribute('data-selected')),
  )

const framesDrawn = async (page: Page): Promise<number> =>
  Number(await page.locator('body').getAttribute('data-frames'))

test('shows a damage caption without requiring autoplay unlock', { tag: CATALOG_TAGS.concat('@ledger:ux/captions') }, async ({ page }) => {
  const faults = watchForFaults(page)

  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

  await callQa<unknown>(page, 'gameplay.damage')

  await expect(page.getByTestId('sound-captions').locator('[data-mx-ui="caption-text"]').first()).toHaveText('You were hurt')
  const audio = await callQa<AudioSnapshot>(page, 'audio.snapshot')
  expect(audio.cueIds).toContain('playerHurt')
  expect(audio.captions).toContainEqual(expect.objectContaining({
    cueId: 'playerHurt',
  }))
  expect(faults.pageErrors).toEqual([])
  expect(faults.consoleErrors).toEqual([])
})

test('reduces player damage with equipped iron armor', { tag: CATALOG_TAGS.concat('@ledger:combat/armor') }, async ({ page }) => {
  const faults = watchForFaults(page)

  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

  const firstLavaContact = (armored: boolean) => page.evaluate(async (equipArmor) => {
    const transport = window.__NERIMA_GAMES_QA__
    if (transport === undefined) throw new Error('missing QA transport')
    const dispatch = async (operation: string): Promise<GameplaySnapshot> => {
      const result = await transport.dispatch('gameplay', operation, null)
      if (result._tag === 'Failure') throw new Error(JSON.stringify(result.error))
      return result.value as GameplaySnapshot
    }
    // Queue both writes before the frame starts, so contact cannot hit between
    // restoring the encounter and equipping the armor.
    const [seeded, armor] = await Promise.all([
      dispatch('seedDuplicateLavaContact'),
      equipArmor ? dispatch('seedIronArmor') : Promise.resolve(undefined),
    ])
    const equipped = armor ?? seeded
    const firstContactDeadlineSecs = equipped.environmentalContact.simulationElapsedSecs + 1
    let damaged = equipped
    while (damaged.environmentalContact.simulationElapsedSecs < firstContactDeadlineSecs) {
      // A frame can run up to 10
      // ticks, so passive regeneration may already have healed part of the
      // first hit; the assertions below account for it from the nutrition delta.
      damaged = await dispatch('snapshot')
      if (damaged.environmentalContact.lastDamageElapsedSecs !== null) {
        return { equipped, damaged }
      }
    }
    throw new Error(`first lava contact did not damage the ${equipArmor ? 'armored' : 'unarmored'} player within one simulation second: ${JSON.stringify({
      seededSimulationElapsedSecs: equipped.environmentalContact.simulationElapsedSecs,
      environmentalContact: damaged.environmentalContact,
      healthPoints: damaged.vitals.healthPoints,
    })}`)
  }, armored)

  // Regeneration cannot heal before the hit (health starts full) and the
  // player is stationary, so the nutrition delta gives the exact heal count.
  const healsBetween = (equipped: GameplaySnapshot, damaged: GameplaySnapshot): number => {
    const heals = regenerationHeals(equipped.vitals, damaged.vitals)
    expect(heals).toBeGreaterThanOrEqual(0)
    expect(heals).toBeCloseTo(Math.round(heals), 5)
    return heals
  }

  const control = await firstLavaContact(false)
  expect(control.equipped.vitals.healthPoints).toBe(20)
  const controlHeals = healsBetween(control.equipped, control.damaged)
  expect(control.damaged.vitals.healthPoints - controlHeals).toBe(16)
  expect(control.damaged.vitals.lastDamageCause).toBeUndefined()

  const { equipped, damaged } = await firstLavaContact(true)
  expect(equipped.environmentalContact.cells.map(({ block, contactDamage }) => ({ block, contactDamage }))).toEqual([
    { block: 'lava', contactDamage: 4 },
    { block: 'lava', contactDamage: 4 },
  ])
  expect(damaged.environmentalContact.cells).toEqual(equipped.environmentalContact.cells)
  expect(equipped.inventory.equipment).toMatchObject({
    head: {
      item: 'iron_helmet',
      count: 1,
      durability: { current: 165, max: 165 },
    },
    chest: {
      item: 'iron_chestplate',
      count: 1,
      durability: { current: 240, max: 240 },
    },
    legs: {
      item: 'iron_leggings',
      count: 1,
      durability: { current: 225, max: 225 },
    },
    feet: {
      item: 'iron_boots',
      count: 1,
      durability: { current: 195, max: 195 },
    },
  })
  expect(equipped.vitals.healthPoints).toBe(20)

  // Java armor/toughness: iron's 15 points and zero toughness leave 13
  // effective points against a 4-point hit: 4 * (1 - 13 / 25) = 1.92.
  const armoredHeals = healsBetween(equipped, damaged)
  expect(damaged.vitals.healthPoints - armoredHeals).toBeCloseTo(18.08, 5)
  expect(damaged.vitals.healthPoints - armoredHeals)
    .toBeGreaterThan(control.damaged.vitals.healthPoints - controlHeals)
  expect(damaged.vitals.lastDamageCause).toBeUndefined()
  expect(damaged.inventory.equipment).toMatchObject({
    head: { durability: { current: 164, max: 165 } },
    chest: { durability: { current: 239, max: 240 } },
    legs: { durability: { current: 224, max: 225 } },
    feet: { durability: { current: 194, max: 195 } },
  })
  expect(faults.pageErrors).toEqual([])
  expect(faults.consoleErrors).toEqual([])
})

const inventoryCount = (current: GameplaySnapshot, item: string): number =>
  current.inventory.slots.reduce(
    (total, slot) => total + (slot?.item === item ? slot.count : 0),
    0,
  )

const grantPointerLock = async (page: Page): Promise<void> => {
  // Headless Chromium's SwiftShader backend cannot grant pointer lock. Model
  // the granted state, then use a real canvas click for the action itself.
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

const seedZombieEncounter = async (page: Page, command: string) => {
  // Capture the baseline before queuing the fixture's spawn request. The
  // entities stage processes that request after this frame-boundary callback.
  const { before, seeded } = await page.evaluate(async (operation) => {
    const transport = window.__NERIMA_GAMES_QA__
    if (transport === undefined) throw new Error('missing QA transport')
    const results = await Promise.all([
      transport.dispatch('gameplay', 'snapshot', null),
      transport.dispatch('gameplay', operation, null),
    ])
    const snapshots = results.map((result) => {
      if (result._tag === 'Failure') throw new Error(JSON.stringify(result.error))
      return result.value as GameplaySnapshot
    })
    return { before: snapshots[0]!, seeded: snapshots[1]! }
  }, command)
  const baselineIds = new Set(before.entities.map(({ id }) => id))
  const identity = ({ id, kind }: EntitySnapshot) => ({ id, kind })
  expect(seeded.entities.filter(({ id }) => baselineIds.has(id)).map(identity)).toEqual(before.entities.map(identity))
  let spawnedZombie: EntitySnapshot | undefined
  await expect.poll(async () => {
    const current = await snapshot(page)
    const added = current.entities.filter(({ id, kind }) => kind === 'zombie' && !baselineIds.has(id))
    if (added.length !== 1) return false
    const zombie = added[0]!
    const rendered = current.renderedEntities.filter(({ id }) => id === zombie.id)
    if (rendered.length !== 1 || rendered[0]?.kind !== 'zombie' || rendered[0]?.category !== 'hostile') return false
    spawnedZombie = zombie
    return true
  }).toBe(true)
  expect(spawnedZombie).toBeDefined()
  return { baselineIds, zombieId: spawnedZombie!.id }
}

test('renders a zombie pursuing the player and persists contact damage', { tag: CATALOG_TAGS }, async ({ page }) => {
  const faults = watchForFaults(page)

  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  const { zombieId } = await seedZombieEncounter(page, 'seedZombiePursuitEncounter')

  await expect.poll(async () => {
    const current = await snapshot(page)
    const zombies = current.entities.filter((entity) => entity.id === zombieId)
    const renderedZombies = current.renderedEntities.filter((entity) => entity.id === zombieId)
    const zombie = zombies[0]
    const renderedZombie = renderedZombies[0]
    return zombies.length === 1
      && renderedZombies.length === 1
      && zombie?.kind === 'zombie'
      && renderedZombie?.kind === 'zombie'
      && renderedZombie.category === 'hostile'
      && zombie.id === renderedZombie.id
  }).toBe(true)

  const pursuitStart = await snapshot(page)
  expect(zombieId).toBeDefined()
  const initialZombie = pursuitStart.entities.find((entity) => entity.id === zombieId)
  expect(initialZombie).toBeDefined()
  const initialDistance = Math.hypot(
    initialZombie!.feetPosition.x - pursuitStart.pose.feetPosition.x,
    initialZombie!.feetPosition.z - pursuitStart.pose.feetPosition.z,
  )
  expect(initialDistance).toBeGreaterThan(2)

  // Zombie pursuit and contact damage both require the mob AI to reach a
  // state over several simulated ticks — see waitForSimulationProgress.
  await waitForSimulationProgress(
    page,
    () => snapshotWithFrames(page),
    (current) => {
      const zombie = current.entities.find((entity) => entity.id === zombieId)
      if (zombie === undefined) return false
      const distance = Math.hypot(
        zombie.feetPosition.x - current.pose.feetPosition.x,
        zombie.feetPosition.z - current.pose.feetPosition.z,
      )
      return distance < initialDistance - 0.5
    },
    { description: 'zombie pursuit closing distance' },
  )

  const hit = await waitForSimulationProgress(
    page,
    () => snapshotWithFrames(page),
    (current) => current.vitals.healthPoints < pursuitStart.vitals.healthPoints,
    { description: 'zombie contact damage' },
  )
  expect(hit.vitals.healthPoints).toBeLessThan(hit.vitals.maxHealthPoints)

  // The player stands still, so natural healing is all that spends nutrition: health may
  // only come back by the heals that nutrition paid for.
  const afterHit: GameplaySnapshot[] = [hit]
  const damaged = await waitForSimulationProgress(
    page,
    () => snapshotWithFrames(page),
    (current) => {
      afterHit.push(current)
      return current.environmentalContact.simulationElapsedSecs
        >= hit.environmentalContact.simulationElapsedSecs + SATURATED_REGEN_TICK_SECS
    },
    { description: 'one natural healing interval after the zombie contact damage' },
  )
  for (const [index, current] of afterHit.slice(1).entries()) {
    const previous = afterHit[index]!
    const heals = regenerationHeals(previous.vitals, current.vitals)
    expect(heals).toBeGreaterThanOrEqual(0)
    expect(heals).toBeCloseTo(Math.round(heals), 5)
    expect(current.vitals.healthPoints, 'the damage stays until natural healing pays for it')
      .toBeLessThanOrEqual(previous.vitals.healthPoints + Math.round(heals))
  }

  expect(damaged.entities.map((entity) => entity.id)).toContain(zombieId)
  expect(damaged.renderedEntities.map((entity) => entity.id)).toContain(zombieId)
  expect(faults.pageErrors).toEqual([])
  expect(faults.consoleErrors).toEqual([])
})

test('renders a lethal zombie encounter and recovers through the Respawn control', { tag: CATALOG_TAGS.concat('@ledger:survival/death-respawn') }, async ({
  page,
}) => {
  const faults = watchForFaults(page)

  await startGameSession(page)
  const body = page.locator('body')
  const hud = page.locator('#hud-root')
  const hotbar = hud.locator('[data-mx-ui="hotbar"]')
  const deathOverlay = hud.locator('[data-mx-ui="death"]')
  const respawn = hud.getByRole('button', { name: 'リスポーン' })
  const inventory = page.locator('#inventory-root')

  await expect(body).toHaveAttribute('data-mc-compose-boot', 'running')
  await expect(hotbar.locator('[data-mx-ui="slot"]')).toHaveCount(9)
  const spawn = await callQa<GameplaySnapshot>(page, 'gameplay.respawn')

  const { baselineIds, zombieId } = await seedZombieEncounter(page, 'seedLethalZombieEncounter')
  const isDeathDrop = (entity: EntitySnapshot) => entity.kind === 'dropped_item' && !baselineIds.has(entity.id)
  await expect.poll(async () => {
    const current = await snapshot(page)
    const simulated = current.entities.find((entity) => entity.id === zombieId && entity.kind === 'zombie')
    const rendered = current.renderedEntities.find((entity) => entity.id === zombieId && entity.kind === 'zombie')
    return simulated !== undefined
      && rendered?.category === 'hostile'
      && simulated.id === rendered.id
  }).toBe(true)
  expect(zombieId).toBeDefined()

  await expect.poll(async () => {
    const current = await snapshot(page)
    const simulatedZombie = current.entities.find((entity) => entity.id === zombieId && entity.kind === 'zombie')
    const simulatedDrops = current.entities.filter(isDeathDrop)
    const cohortIds = new Set([zombieId, ...simulatedDrops.map(({ id }) => id)])
    const renderedZombie = current.renderedEntities.find((entity) => entity.id === zombieId && entity.kind === 'zombie')
    const renderedDrops = current.renderedEntities.filter(
      (entity) => entity.kind === 'dropped_item' && cohortIds.has(entity.id),
    )
    return {
      simulationEntityCount: current.entities.filter(({ id }) => cohortIds.has(id)).length,
      simulationZombieId: simulatedZombie?.id,
      simulationDropIds: simulatedDrops.map((entity) => entity.id).sort(),
      renderedEntityCount: current.renderedEntities.filter(({ id }) => cohortIds.has(id)).length,
      renderedZombieId: renderedZombie?.id,
      renderedZombieCategory: renderedZombie?.category,
      renderedDropIds: renderedDrops.map((entity) => entity.id).sort(),
      renderedDropCategories: renderedDrops.map((entity) => entity.category),
      healthPoints: current.vitals.healthPoints,
      dead: current.dead,
      lastDamageCause: current.vitals.lastDamageCause,
    }
  }).toEqual({
    simulationEntityCount: 5,
    simulationZombieId: zombieId,
    simulationDropIds: expect.arrayContaining([
      expect.any(String),
      expect.any(String),
      expect.any(String),
      expect.any(String),
    ]),
    renderedEntityCount: 5,
    renderedZombieId: zombieId,
    renderedZombieCategory: 'hostile',
    renderedDropIds: expect.arrayContaining([
      expect.any(String),
      expect.any(String),
      expect.any(String),
      expect.any(String),
    ]),
    renderedDropCategories: ['item', 'item', 'item', 'item'],
    healthPoints: 0,
    dead: true,
    lastDamageCause: 'mob',
  })

  const deathSnapshot = await snapshot(page)
  expect(deathSnapshot.entities.filter(isDeathDrop).map(({ item, count }) => ({ item, count }))
    .sort((left, right) => String(left.item).localeCompare(String(right.item)))).toEqual([
    { item: 'oak_planks', count: 4 },
    { item: 'potato', count: 2 },
    { item: 'stone_pickaxe', count: 1 },
    { item: 'torch', count: 8 },
  ])
  const dropIds = deathSnapshot.entities
    .filter(isDeathDrop)
    .map((entity) => entity.id)
    .sort()
  expect(dropIds).toHaveLength(4)
  const cohortIds = new Set([zombieId, ...dropIds])
  expect(
    deathSnapshot.renderedEntities
      .filter((entity) => entity.kind === 'dropped_item' && cohortIds.has(entity.id))
      .map((entity) => entity.id)
      .sort(),
  ).toEqual(dropIds)

  await expect(deathOverlay).toBeVisible()
  await expect(respawn).toBeVisible()

  const selectedBeforeLockedInput = await selectedSlotIndex(hotbar)
  const otherDigit = ((selectedBeforeLockedInput + 1) % 9) + 1
  await page.keyboard.press(`Digit${String(otherDigit)}`)
  await page.keyboard.press('KeyE')
  await expect.poll(() => selectedSlotIndex(hotbar)).toBe(selectedBeforeLockedInput)
  await expect(inventory).toBeHidden()
  await expect(body).toHaveAttribute('data-inventory-open', 'false')

  const framesAtDeath = await framesDrawn(page)
  await respawn.click()

  await expect.poll(async () => {
    const current = await snapshot(page)
    return {
      pose: {
        yawRadians: current.pose.yawRadians,
        pitchRadians: current.pose.pitchRadians,
      },
      healthPoints: current.vitals.healthPoints,
      maxHealthPoints: current.vitals.maxHealthPoints,
      lastDamageCause: current.vitals.lastDamageCause ?? null,
      dead: current.dead,
      entityCount: current.entityCount - current.entities.filter(({ id }) => !cohortIds.has(id)).length,
      simulationZombieIds: current.entities
        .filter((entity) => entity.id === zombieId && entity.kind === 'zombie')
        .map((entity) => entity.id),
      simulationDropIds: current.entities
        .filter((entity) => entity.kind === 'dropped_item' && cohortIds.has(entity.id))
        .map((entity) => entity.id)
        .sort(),
      renderedZombieIds: current.renderedEntities
        .filter((entity) => entity.id === zombieId && entity.kind === 'zombie')
        .map((entity) => entity.id),
      renderedDropIds: current.renderedEntities
        .filter((entity) => entity.kind === 'dropped_item' && cohortIds.has(entity.id))
        .map((entity) => entity.id)
        .sort(),
      renderedDropCategories: current.renderedEntities
        .filter((entity) => entity.kind === 'dropped_item' && cohortIds.has(entity.id))
        .map((entity) => entity.category),
    }
  }).toEqual({
    pose: {
      yawRadians: spawn.pose.yawRadians,
      pitchRadians: spawn.pose.pitchRadians,
    },
    healthPoints: spawn.vitals.maxHealthPoints,
    maxHealthPoints: spawn.vitals.maxHealthPoints,
    lastDamageCause: null,
    dead: false,
    entityCount: 5,
    simulationZombieIds: [zombieId],
    simulationDropIds: dropIds,
    renderedZombieIds: [zombieId],
    renderedDropIds: dropIds,
    renderedDropCategories: ['item', 'item', 'item', 'item'],
  })

  const respawned = await snapshot(page)
  expect(Math.abs(respawned.pose.feetPosition.x - spawn.pose.feetPosition.x)).toBeLessThanOrEqual(10)
  expect(Math.abs(respawned.pose.feetPosition.z - spawn.pose.feetPosition.z)).toBeLessThanOrEqual(10)
  await expect(deathOverlay).toBeHidden()
  await expect(respawn).toBeHidden()
  await expect.poll(() => framesDrawn(page)).toBeGreaterThan(framesAtDeath)
  expect(faults.pageErrors).toEqual([])
  expect(faults.consoleErrors).toEqual([])
})

test('preserves Nether death drops and unrelated drops across respawn', { tag: CATALOG_TAGS.concat('@ledger:survival/death-respawn') }, async ({ page }) => {
  const faults = watchForFaults(page)

  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

  // Death loot supplies the unrelated drop without relying on random mob loot.
  await callQa(page, 'gameplay.seedFoodUseEncounter')
  await callQa(page, 'gameplay.seedSmokeGroundingEncounter')
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-player-grounded', 'true')
  for (let hit = 0; hit < 5 && !(await snapshot(page)).dead; hit += 1) {
    await callQa(page, 'gameplay.damage')
  }
  await expect.poll(async () => (await snapshot(page)).dead).toBe(true)

  await expect.poll(async () => {
    const current = await snapshot(page)
    return current.entities.filter((entity) => entity.kind === 'dropped_item').length
  }).toBe(1)
  const unrelatedDropId = (await snapshot(page)).entities.find(
    (entity) => entity.kind === 'dropped_item',
  )?.id
  expect(unrelatedDropId).toBeDefined()

  await callQa<unknown>(page, 'gameplay.seedFoodUseEncounter')
  await callQa<unknown>(page, 'gameplay.enterNether')
  for (let hit = 0; hit < 5; hit += 1) {
    await callQa<unknown>(page, 'gameplay.damage')
  }
  // The death-drop entity is created on a later frame tick than the QA
  // damage calls that kill the player, same as the unrelated drop polled for
  // above — a bare snapshot() taken immediately after the loop can read
  // before that tick has run, especially at CI's lower frame rate. Poll for
  // it, mirroring the pattern above, before reading the settled snapshot.
  //
  // No `id !== unrelatedDropId` exclusion here: entity ids are per-dimension
  // serials (`dropped_item-N`), so the overworld drop's id can literally
  // collide with the nether death drop's — on a slow runner a natural nether
  // spawn takes serial 0 first, the death drop becomes dropped_item-1, and an
  // id exclusion filters the real death drop out forever (the CI-only flat
  // zero this comment replaces). The nether roster cannot contain the
  // overworld drop at all — this test's own cross-dimension assertions below
  // rely on exactly that scoping — so every dropped_item here IS death loot.
  await expect.poll(async () => {
    const current = await snapshot(page)
    return current.entities.filter((entity) => entity.kind === 'dropped_item').length
  }).toBe(1)
  const death = await snapshot(page)
  expect(death.dimension).toBe('nether')
  expect(death.dead).toBe(true)
  const deathDropIds = death.entities
    .filter((entity) => entity.kind === 'dropped_item')
    .map((entity) => entity.id)
    .sort()
  expect(deathDropIds).toHaveLength(1)

  const respawned = await callQa<GameplaySnapshot>(page, 'gameplay.respawn')
  expect(respawned.dimension).toBe('overworld')
  expect(
    respawned.entities
      .filter((entity) => entity.kind === 'dropped_item')
      .map((entity) => entity.id)
      .sort(),
  ).toEqual([unrelatedDropId!])

  await callQa<unknown>(page, 'gameplay.enterNether')
  expect(
    (await snapshot(page)).entities
      .filter((entity) => entity.kind === 'dropped_item')
      .map((entity) => entity.id)
      .sort(),
  ).toEqual(deathDropIds)
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const countBeforePickup = (await snapshot(page)).entities.filter(
      (entity) => entity.kind === 'dropped_item',
    ).length
    if (countBeforePickup === 0) break
    await callQa<unknown>(page, 'gameplay.targetNearestDroppedItem')
    await expect.poll(async () => {
      const current = await snapshot(page)
      return current.entities.filter((entity) => entity.kind === 'dropped_item').length
    }).toBeLessThan(countBeforePickup)
  }
  const recovered = await snapshot(page)
  expect(recovered.entities.filter((entity) => entity.kind === 'dropped_item')).toEqual([])
  expect(inventoryCount(recovered, 'potato')).toBe(2)

  expect(faults.pageErrors).toEqual([])
  expect(faults.consoleErrors).toEqual([])
})

test('eats the selected potato through a right-click use action', { tag: CATALOG_TAGS.concat('@ledger:survival/hunger') }, async ({ page }) => {
  const faults = watchForFaults(page)

  await startGameSession(page)
  const body = page.locator('body')
  const canvas = page.locator('#game-canvas')
  await expect(body).toHaveAttribute('data-mc-compose-boot', 'running')

  await canvas.hover()
  const seeded = await callQa<GameplaySnapshot>(page, 'gameplay.seedFoodUseEncounter')
  expect(seeded.vitals.healthPoints).toBeLessThan(seeded.vitals.maxHealthPoints)
  expect(seeded.vitals.hungerPoints).toBeLessThan(seeded.vitals.maxHungerPoints)
  const potatoesBefore = inventoryCount(seeded, 'potato')
  expect(potatoesBefore).toBe(2)

  await grantPointerLock(page)
  await page.mouse.down({ button: 'right' })

  await expect.poll(async () => {
    const current = await snapshot(page)
    return {
      potatoes: inventoryCount(current, 'potato'),
      hungerPoints: current.vitals.hungerPoints,
    }
  }).toEqual({
    potatoes: potatoesBefore - 1,
    hungerPoints: seeded.vitals.hungerPoints + 1,
  })
  await page.mouse.up({ button: 'right' })

  expect(faults.pageErrors).toEqual([])
  expect(faults.consoleErrors).toEqual([])
})

test('consumes one fire charge only after successful ignition', { tag: CATALOG_TAGS }, async ({ page }) => {
  const faults = watchForFaults(page)

  await startGameSession(page)
  const canvas = page.locator('#game-canvas')
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await canvas.hover()
  const seeded = await callQa<GameplaySnapshot>(page, 'gameplay.seedFireChargeIgnition')
  const chargesBefore = inventoryCount(seeded, 'fire_charge')
  expect(chargesBefore).toBe(2)
  expect(seeded.ignitionTarget.block).toBe(0)

  await grantPointerLock(page)
  await canvas.click({ button: 'right' })

  await expect.poll(async () => {
    const current = await snapshot(page)
    return {
      item: current.itemUse?.heldItem,
      success: current.itemUse?.success,
      outcome: current.itemUse?.outcome.outcome._tag,
      charges: inventoryCount(current, 'fire_charge'),
      litAt: current.itemUse?.outcome.outcome.position,
      ignitedBlock: current.itemUse?.ignitedBlock,
    }
  }).toEqual({
    item: 'fire_charge',
    success: true,
    outcome: 'Lit',
    charges: chargesBefore - 1,
    litAt: seeded.ignitionTarget.position,
    ignitedBlock: Option.getOrThrow(blockIdOf('fire')),
  })

  await page.waitForTimeout(100)
  expect(inventoryCount(await snapshot(page), 'fire_charge')).toBe(chargesBefore - 1)
  expect(faults.pageErrors).toEqual([])
  expect(faults.consoleErrors).toEqual([])
})

test('does not consume a fire charge when ignition is refused', { tag: CATALOG_TAGS }, async ({ page }) => {
  const faults = watchForFaults(page)

  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  const seeded = await callQa<GameplaySnapshot>(page, 'gameplay.seedRefusedFireChargeIgnition')
  const chargesBefore = inventoryCount(seeded, 'fire_charge')

  await expect.poll(async () => {
    const current = await snapshot(page)
    return {
      item: current.itemUse?.heldItem,
      success: current.itemUse?.success,
      outcome: current.itemUse?.outcome.outcome._tag,
      charges: inventoryCount(current, 'fire_charge'),
    }
  }).toEqual({
    item: 'fire_charge',
    success: false,
    outcome: 'Occupied',
    charges: chargesBefore,
  })

  expect(faults.pageErrors).toEqual([])
  expect(faults.consoleErrors).toEqual([])
})

test('damages flint and steel after successful ignition', { tag: CATALOG_TAGS }, async ({ page }) => {
  const faults = watchForFaults(page)

  await startGameSession(page)
  const canvas = page.locator('#game-canvas')
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await canvas.hover()
  const seeded = await callQa<GameplaySnapshot>(page, 'gameplay.seedFlintAndSteelIgnition')
  const toolsBefore = inventoryCount(seeded, 'flint_and_steel')
  const durabilityBefore = seeded.inventory.durability[0]?.current
  expect(durabilityBefore).toBe(64)

  await grantPointerLock(page)
  await canvas.click({ button: 'right' })

  await expect.poll(async () => {
    const current = await snapshot(page)
    return {
      item: current.itemUse?.heldItem,
      success: current.itemUse?.success,
      outcome: current.itemUse?.outcome.outcome._tag,
      tools: inventoryCount(current, 'flint_and_steel'),
      durability: current.inventory.durability[0]?.current,
    }
  }).toEqual({
    item: 'flint_and_steel',
    success: true,
    outcome: 'Lit',
    tools: toolsBefore,
    durability: 63,
  })

  expect(faults.pageErrors).toEqual([])
  expect(faults.consoleErrors).toEqual([])
})

test('lights a completed obsidian portal frame with flint and steel', { tag: CATALOG_TAGS }, async ({ page }) => {
  const faults = watchForFaults(page)

  await startGameSession(page)
  const canvas = page.locator('#game-canvas')
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await canvas.hover()
  const seeded = await callQa<GameplaySnapshot>(
    page,
    'gameplay.seedPortalIgnitionEncounter',
  )
  expect(seeded.inventory.durability[0]?.current).toBe(64)

  await grantPointerLock(page)
  await canvas.click({ button: 'right' })

  await expect.poll(async () => {
    const current = await snapshot(page)
    return {
      item: current.itemUse?.heldItem,
      success: current.itemUse?.success,
      outerOutcome: current.itemUse?.outcome._tag,
      innerOutcome: current.itemUse?.outcome.outcome._tag,
      ignitionBlock: current.ignitionTarget.block,
      portalInteriorBlock: current.activePortal?.interiorBlock ?? null,
      registered: current.portals.some((portal) =>
        portal.dimension === 'overworld'
        && portal.position.x === 8
        && portal.position.y === 66
        && portal.position.z === 9
      ),
      durability: current.inventory.durability[0]?.current,
    }
  }).toEqual({
    item: 'flint_and_steel',
    success: true,
    outerOutcome: 'Portal',
    innerOutcome: 'Lit',
    ignitionBlock: 118,
    portalInteriorBlock: 118,
    registered: true,
    durability: 63,
  })

  expect(faults.pageErrors).toEqual([])
  expect(faults.consoleErrors).toEqual([])
})

test('mines only after continuous hold and exposes progress at the crosshair', { tag: CATALOG_TAGS.concat('@ledger:survival/mining') }, async ({
  page,
}) => {
  const faults = watchForFaults(page)

  await startGameSession(page)
  const body = page.locator('body')
  const canvas = page.locator('#game-canvas')
  const progress = page.locator('[data-mx-ui="crosshair-progress"]')
  await expect(body).toHaveAttribute('data-mc-compose-boot', 'running')

  const seeded = await callQa<GameplaySnapshot>(page, 'gameplay.seedCreativeBreakEncounter')
  expect(seeded.inventory.slots[0]?.item).toBe('stone')
  const breaksBefore = Number(await canvas.getAttribute('data-breaks-requested'))
  await callQa<unknown>(page, 'gameplay.setPose', 40)
  await canvas.hover()
  await grantPointerLock(page)

  await page.mouse.down({ button: 'left' })
  await expect(progress).toBeVisible()
  const firstProgress = await waitForSimulationProgress(
    page,
    () => progress.evaluate((element) => ({
      frames: Number(document.body.getAttribute('data-frames')),
      value: Number(element.getAttribute('aria-valuenow')),
    })),
    (value) => value > 0 && value < 100,
    { description: 'mining progress starts' },
  )
  expect(firstProgress).toBeGreaterThan(0)
  expect(firstProgress).toBeLessThan(100)
  // Mining progress accumulates over simulated frames — see
  // waitForSimulationProgress.
  await waitForSimulationProgress(
    page,
    () => progress.evaluate((element) => ({
      frames: Number(document.body.getAttribute('data-frames')),
      value: Number(element.getAttribute('aria-valuenow')),
    })),
    (value) => value > firstProgress,
    { description: 'mining progress increase' },
  )
  await page.mouse.up({ button: 'left' })

  await expect(progress).toBeHidden()
  await page.waitForTimeout(100)
  expect((await snapshot(page)).target.block).toBe(40)
  await expect.poll(async () => Number(await canvas.getAttribute('data-breaks-requested')))
    .toBe(breaksBefore)

  await callQa<GameplaySnapshot>(page, 'gameplay.seedChestTransferMetadata')
  await page.keyboard.press('Digit1')
  const miningFixture = await callQa<GameplaySnapshot>(page, 'gameplay.setPose', 2)
  expect(miningFixture.target.block, 'second hold target is stone').toBe(2)
  expect(miningFixture.inventory.slots[0]?.item, 'second hold tool is a diamond pickaxe')
    .toBe('diamond_pickaxe')
  await canvas.evaluate((element) => {
    element.addEventListener('pointerdown', (event) => {
      if (event instanceof PointerEvent) element.setAttribute('data-test-pointer-buttons', String(event.buttons))
    }, { once: true })
  })
  await page.mouse.down({ button: 'left' })
  try {
    await waitForSimulationProgress(
      page,
      async () => {
        const current = await snapshotWithFrames(page)
        const input = await canvas.evaluate((element) => ({
          locked: document.pointerLockElement === element,
          pointerButtons: element.getAttribute('data-test-pointer-buttons'),
          breaks: element.getAttribute('data-breaks-requested'),
          progress: document.querySelector('[data-mx-ui="crosshair-progress"]')?.getAttribute('aria-valuenow'),
        }))
        return {
          frames: current.frames,
          value: { ...input, target: current.value.target },
        }
      },
      (value) => value.breaks === String(breaksBefore + 1),
      { description: 'mining break completion' },
    )
    await page.waitForTimeout(250)
    await expect(canvas).toHaveAttribute('data-breaks-requested', String(breaksBefore + 1))
  } finally {
    await page.mouse.up({ button: 'left' })
  }
  await expect(progress).toBeHidden()

  expect(faults.pageErrors).toEqual([])
  expect(faults.consoleErrors).toEqual([])
})

test('kills a hostile with a left click and collects its dropped item', { tag: CATALOG_TAGS.concat('@ledger:combat/melee') }, async ({ page }) => {
  const faults = watchForFaults(page)

  await startGameSession(page)
  const body = page.locator('body')
  const canvas = page.locator('#game-canvas')
  await expect(body).toHaveAttribute('data-mc-compose-boot', 'running')

  // A creeper drops zero to two gunpowder, so kill fresh ones until one drops: the pickup
  // below then has a drop to observe on every run.
  const killSeededCreeper = async () => {
    await canvas.hover()
    const { before, seeded: seededSnapshot } = await page.evaluate(async () => {
      const transport = window.__NERIMA_GAMES_QA__
      if (transport === undefined) throw new Error('missing QA transport')
      const results = await Promise.all([
        transport.dispatch('gameplay', 'snapshot', null),
        transport.dispatch('gameplay', 'seedMeleeDropEncounter', null),
      ])
      const snapshots = results.map((result) => {
        if (result._tag === 'Failure') throw new Error(JSON.stringify(result.error))
        return result.value as GameplaySnapshot
      })
      return { before: snapshots[0]!, seeded: snapshots[1]! }
    })
    const baselineIds = new Set(before.entities.map(({ id }) => id))
    const added = seededSnapshot.entities.filter(({ id }) => !baselineIds.has(id))
    expect(added.map(({ kind, healthPoints }) => ({ kind, healthPoints })))
      .toEqual([{ kind: 'creeper', healthPoints: 1 }])
    const creeperId = added[0]!.id
    expect(seededSnapshot.inventory.slots[0]).toEqual({
      item: 'wooden_sword',
      count: 1,
      components: Result.getOrThrow(itemComponents('wooden_sword')),
    })
    expect(seededSnapshot.inventory.durability[0]).toEqual({
      current: 59,
      max: 59,
    })
    const gunpowderBefore = inventoryCount(seededSnapshot, 'gunpowder')

    // Headless Chromium's SwiftShader backend cannot grant pointer lock. Model
    // the granted state, then use a real canvas click for the attack itself.
    await grantPointerLock(page)
    await page.mouse.down({ button: 'left' })
    await page.waitForTimeout(250)
    await page.mouse.up({ button: 'left' })

    await expect.poll(async () => {
      const current = await snapshot(page)
      return current.entities.filter((entity) => entity.id === creeperId)
    }).toEqual([])
    await expect
      .poll(
        async () =>
          (await snapshot(page)).inventory.durability[0]?.current ?? null,
      )
      .toBe(58)
    expect((await callQa<AudioSnapshot>(page, 'audio.snapshot')).cueIds).toContain('entityHit')

    const drops = (await snapshot(page)).mobDrops.filter((drop) => drop.source === creeperId)
    expect(drops.length).toBeLessThanOrEqual(1)
    return { baselineIds, gunpowderBefore, drop: drops[0] }
  }

  let kill = await killSeededCreeper()
  for (let attempt = 1; attempt < 12 && kill.drop === undefined; attempt += 1) {
    kill = await killSeededCreeper()
  }
  const { baselineIds, gunpowderBefore, drop } = kill
  expect(drop, 'one of twelve creepers drops gunpowder').toBeDefined()
  expect(drop!.item).toBe('gunpowder')
  expect(drop!.count).toBeGreaterThan(0)
  expect(drop!.count).toBeLessThanOrEqual(2)
  await page.keyboard.down('KeyW')
  try {
    await expect.poll(async () => {
      const current = await snapshot(page)
      return {
        droppedItems: current.entities.filter((entity) =>
          entity.kind === 'dropped_item' && !baselineIds.has(entity.id)
        ).length,
        gunpowder: inventoryCount(current, 'gunpowder'),
      }
    }).toEqual({ droppedItems: 0, gunpowder: gunpowderBefore + drop!.count })
  } finally {
    await page.keyboard.up('KeyW')
  }

  expect(faults.pageErrors).toEqual([])
  expect(faults.consoleErrors).toEqual([])
})

test('lands a melee attack on a full-health hostile after spawnFullHealthHostile repositions the player', { tag: CATALOG_TAGS }, async ({ page }) => {
  const faults = watchForFaults(page)

  await startGameSession(page)
  const body = page.locator('body')
  const canvas = page.locator('#game-canvas')
  await expect(body).toHaveAttribute('data-mc-compose-boot', 'running')

  await canvas.hover()
  await page.evaluate(() => {
    const gameCanvas = document.querySelector<HTMLCanvasElement>('#game-canvas')
    if (gameCanvas === null) throw new Error('missing game canvas')
    Object.defineProperty(document, 'pointerLockElement', {
      configurable: true,
      get: () => gameCanvas,
    })
    document.dispatchEvent(new Event('pointerlockchange'))
  })

  // spawnFullHealthHostile repositions the player with poseLookingAt, which
  // centers the eye on the mob's own middle — for a ground-level mob that
  // drops the feet below the surface with nothing guaranteed solid
  // underneath. A free-falling player passes out of the melee targeting
  // cylinder (radius 0.9, reach 3) in well under half a second, so "does the
  // player eventually land somewhere" is not the defect: even a player who
  // free-fell onto distant real terrain would pass a bare grounded check.
  //
  // targetNearestHostile shares restoreLookingAt and is called before every
  // swing here, mirroring end-journey.e2e.ts's collectMobDrop — the same
  // pattern that already exercises this fixture reliably over many repeated
  // encounters.
  for (const [command, kind, maxHealth] of [
    ['gameplay.spawnFullHealthBlaze', 'blaze', 20],
    ['gameplay.spawnFullHealthEnderman', 'enderman', 40],
  ] as const) {
    await callQa<unknown>(page, command)
    let landed = false
    for (let attempt = 0; attempt < 10 && !landed; attempt += 1) {
      await callQa<unknown>(page, 'gameplay.targetNearestHostile')
      await page.mouse.down({ button: 'left' })
      await page.waitForTimeout(250)
      await page.mouse.up({ button: 'left' })
      const health = (await snapshot(page)).entities.find((entity) => entity.kind === kind)?.healthPoints
      landed = health !== undefined && health < maxHealth
    }
    expect(
      landed,
      `${command} should let a melee attack land on the freshly spawned ${kind} within 10 attempts`,
    ).toBe(true)
  }

  expect(faults.pageErrors).toEqual([])
  expect(faults.consoleErrors).toEqual([])
})

test('grounds the player within a couple of frames after spawnFullHealthHostile repositions them', { tag: CATALOG_TAGS }, async ({ page }) => {
  const faults = watchForFaults(page)

  await startGameSession(page)
  const body = page.locator('body')
  const canvas = page.locator('#game-canvas')
  await expect(body).toHaveAttribute('data-mc-compose-boot', 'running')

  await canvas.hover()
  // A wall-clock bound on "how long until grounded" is load-sensitive (the
  // suite runs concurrently with other work) and doesn't distinguish the
  // bug from the fix anyway: both eventually settle onto whatever real
  // terrain is below, given enough time. What actually differs is the
  // SIMULATED frame count — main.ts clamps every frame's delta to
  // MAX_FRAME_SECS, so simulating the ~500-600ms fall the bug produces
  // costs a floor on frames regardless of host speed, where the fix costs
  // one. Counting data-frames (not wall-clock) makes the assertion tight
  // without being flaky under load.
  // The spawn and the polling both run INSIDE the page, in one round trip per
  // command. Driving them from the test process instead would count the
  // round trips themselves: the game keeps rendering during every `evaluate`
  // and `getAttribute`, so a handful of frames elapse purely to observe, and
  // on a slower runner that observation cost alone exceeded the budget this
  // asserts. Measuring from inside the page removes the observer from the
  // measurement, which is the only way a bound this tight can mean anything.
  for (const command of ['gameplay.spawnFullHealthBlaze', 'gameplay.spawnFullHealthEnderman'] as const) {
    const framesToGround = await page.evaluate(async (commandName) => {
      const transport = window.__NERIMA_GAMES_QA__
      if (transport === undefined) throw new Error('missing QA transport')
      const framesNow = (): number => Number(document.body.getAttribute('data-frames'))
      const isGrounded = (): boolean =>
        document.querySelector('#game-canvas')?.getAttribute('data-player-grounded') === 'true'
      const nextFrame = async (): Promise<void> => {
        await new Promise((resolve) => { requestAnimationFrame(() => resolve(undefined)) })
      }
      const start = framesNow()
      const result = await transport.dispatch('gameplay', commandName.slice('gameplay.'.length), null)
      if (result._tag === 'Failure') throw new Error(`QA command failed: ${JSON.stringify(result.error)}`)
      for (let frame = 0; frame < 200; frame += 1) {
        if (isGrounded()) return framesNow() - start
        await nextFrame()
      }
      return Number.POSITIVE_INFINITY
    }, command)
    expect(
      framesToGround,
      `${command} took ${String(framesToGround)} frames to ground the player`,
    ).toBeLessThanOrEqual(3)
  }

  expect(faults.pageErrors).toEqual([])
  expect(faults.consoleErrors).toEqual([])
})

test('spawns a full-health hostile with an initialised behaviour rather than an inert one', { tag: CATALOG_TAGS }, async ({ page }) => {
  const faults = watchForFaults(page)

  await startGameSession(page)
  const body = page.locator('body')
  const canvas = page.locator('#game-canvas')
  await expect(body).toHaveAttribute('data-mc-compose-boot', 'running')

  await canvas.hover()
  for (const [command, kind] of [
    ['gameplay.spawnFullHealthBlaze', 'blaze'],
    ['gameplay.spawnFullHealthEnderman', 'enderman'],
  ] as const) {
    const seeded = await callQa<GameplaySnapshot>(page, command)
    const mob = seeded.entities.find((entity) => entity.kind === kind)
    // A raw `undefined` behaviour is what mx-gameplay's sweepMobs treats as
    // "no rule for this mob" — the same inert treatment a pig gets — and
    // that bailout sits ahead of the enderman-specific branch, so an
    // enderman spawned with `behaviour: undefined` never reaches its
    // teleport logic on any frame. The teleport itself is a probabilistic
    // roll (~5% per frame while chasing), so asserting one happened within a
    // bounded window would be flaky; asserting the behaviour actually
    // initialised is the deterministic half of the same fact, and it is
    // false on both mob kinds before the fix since both went through the
    // same `behaviour: undefined` spawn call.
    expect(mob?.behaviour, `${command} should give ${kind} an initial behaviour`).toBeDefined()
  }

  expect(faults.pageErrors).toEqual([])
  expect(faults.consoleErrors).toEqual([])
})

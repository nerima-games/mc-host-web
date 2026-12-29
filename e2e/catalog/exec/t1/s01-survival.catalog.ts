import { expect, type Page } from '@playwright/test'
import type { BlockType, ItemType } from '@nerima-games/mc-kernel'
import {
  EntityKind, INVENTORY_SLOT_COUNT, durabilityForItem, equip, equipmentItem, itemStack, storageFromInventory, type EquipmentSlot,
} from '@nerima-games/mc-sim'
import { StatusEffectStateSchema, initialBehaviourOfKind } from '@nerima-games/mx-gameplay'
import { Result, Schema } from 'effect'

import type { SessionState } from '../../../../apps/web/session-persistence'
import { savedWorld, type SlotSpec } from '../../../../test/fixtures/catalog-save'
import { lookAt } from '../../../drivers/input'
import { ensurePointerLock, lookAtPoint } from '../../../drivers/navigate'
import { observe } from '../../../drivers/observe'
import { readFixture } from '../../../helpers/open-fixture'
import { waitForSimulationProgress } from '../../../helpers/simulation-wait'
import { test } from '../../cases/measured'
import { openScene } from '../save-fixture'
import { waitForWorld } from '../sky-scene'

/** The top of the stage floor: high enough that only sky is around it. */
const GROUND = 200
const MIDNIGHT = 0
const NOON = 12_000

type Vec = { readonly x: number; readonly y: number; readonly z: number }
type Placed = readonly [x: number, y: number, z: number, block: BlockType]
type Vitals = {
  readonly healthPoints: number
  readonly hungerPoints: number
  readonly saturation: number
  readonly exhaustion: number
  readonly totalExperience: number
}
type Snapshot = {
  readonly pose: { readonly feetPosition: Vec }
  readonly environmentalContact: { readonly simulationElapsedSecs: number }
  readonly fall: { readonly grounded: boolean }
  readonly dead: boolean
  readonly vitals: Vitals
  readonly inventory: { readonly slots: ReadonlyArray<{ readonly item: string; readonly count: number } | null> }
  readonly statusEffects: { readonly effects: ReadonlyArray<{ readonly type: string; readonly remainingSecs: number; readonly amplifier: number }> }
  readonly entities: ReadonlyArray<{ readonly id: string; readonly kind: string; readonly feetPosition: Vec; readonly healthPoints: number; readonly item?: string; readonly count?: number }>
}

test.use({ viewport: { width: 640, height: 360 }, trace: 'retain-on-failure' })

const box = (
  [x0, x1]: readonly [number, number],
  [y0, y1]: readonly [number, number],
  [z0, z1]: readonly [number, number],
  block: BlockType,
): Placed[] => {
  const cells: Placed[] = []
  for (let x = x0; x <= x1; x += 1) {
    for (let y = y0; y <= y1; y += 1) {
      for (let z = z0; z <= z1; z += 1) cells.push([x, y, z, block])
    }
  }
  return cells
}

/** 48 blocks toward -z and 13 wide. */
const FIELD = box([2, 14], [GROUND - 1, GROUND - 1], [-32, 15], 'stone')
/** The part of it nearer than 24 blocks: at night other mobs would come to the rest. */
const NEAR_FIELD = FIELD.filter(([, , z]) => z >= -8)
const START: Vec = { x: 8.5, y: GROUND, z: 14.5 }

type Stage = {
  readonly blocks: ReadonlyArray<Placed>
  readonly from?: Vec
  readonly pitch?: number
  readonly slots?: ReadonlyArray<SlotSpec>
  readonly worn?: Partial<Record<EquipmentSlot, ItemType>>
  readonly vitals?: Partial<Vitals>
  readonly ticks?: number
  readonly mob?: { readonly kind: 'zombie'; readonly at: Vec; readonly health: number }
  readonly effects?: ReadonlyArray<{ readonly type: string; readonly amplifier: number; readonly remainingSecs: number }>
}

const carried = ({ slots = [], worn = {} }: Stage): SessionState['storage'] => {
  const stacks = slots.map(({ item, count }) => Result.getOrThrow(itemStack(item as never, count ?? 1)))
  const storage = storageFromInventory({ slots: Array.from({ length: INVENTORY_SLOT_COUNT }, (_, index) => stacks[index]) })
  let { equipment } = storage
  for (const [slot, item] of Object.entries(worn) as ReadonlyArray<[EquipmentSlot, ItemType]>) {
    const stack = Result.getOrThrow(itemStack(item as never, 1))
    equipment = equip(equipment, slot, Result.getOrThrow(equipmentItem(stack, durabilityForItem(item)))).equipment
  }
  return { ...storage, equipment }
}

const snapshot = (page: Page): Promise<Snapshot> => observe<Snapshot>(page, 'gameplay.snapshot')

const open = async (page: Page, stage: Stage): Promise<void> => {
  const base = readFixture('F01')
  const { state } = savedWorld(base.records, base.sessionId)
  const { mob } = stage
  await openScene(page, 'F01', {
    blocks: stage.blocks.map(([x, y, z, block]) => ({ dimension: 'overworld', at: { x, y, z }, block })),
    state: {
      storage: carried(stage),
      player: { feetPosition: stage.from ?? START, yawRadians: 0, pitchRadians: stage.pitch ?? 0 },
      time: { ...state.time, ticks: stage.ticks ?? NOON },
      vitals: { ...state.vitals, ...stage.vitals } as SessionState['vitals'],
      statusEffects: Schema.decodeUnknownSync(StatusEffectStateSchema)({
        effects: (stage.effects ?? []).map((effect) => ({ ...effect, pulseClockSecs: 0 })),
      }),
      entities: {
        overworld: {
          entities: mob === undefined ? [] : [{
            id: 'target', kind: mob.kind, feetPosition: mob.at, healthPoints: mob.health, behaviour: initialBehaviourOfKind(EntityKind(mob.kind)),
          }],
          nextSerial: 1,
        },
        nether: { entities: [], nextSerial: 0 },
        end: { entities: [], nextSerial: 0 },
      } as unknown as SessionState['entities'],
    },
  })
  await waitForWorld(page)
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-player-grounded', 'true')
  await ensurePointerLock(page)
  // A button pressed before the page hears that the pointer is locked is never counted as held.
  await advance(page, 0.5)
}

const until = (page: Page, done: (value: Snapshot) => boolean, description: string): Promise<Snapshot> =>
  waitForSimulationProgress(
    page,
    async () => ({ frames: Number(await page.locator('body').getAttribute('data-frames')), value: await snapshot(page) }),
    done,
    { description, frameStallTimeoutMs: 20_000 },
  )

/** Waits until `done` holds or `secs` simulated seconds are over, and returns what is there then. */
const within = async (page: Page, secs: number, done: (value: Snapshot) => boolean, description: string): Promise<Snapshot> => {
  const limit = (await snapshot(page)).environmentalContact.simulationElapsedSecs + secs
  return until(page, (value) => done(value) || value.environmentalContact.simulationElapsedSecs >= limit, description)
}

/** The same, and fails when `done` does not hold by then. */
const inTime = async (page: Page, secs: number, done: (value: Snapshot) => boolean, description: string): Promise<Snapshot> => {
  const value = await within(page, secs, done, description)
  expect(done(value), `${description} within ${String(secs)} simulated seconds`).toBe(true)
  return value
}

const advance = (page: Page, secs: number): Promise<Snapshot> => within(page, secs, () => false, `${String(secs)} simulated seconds`)

const hold = async (page: Page, keys: ReadonlyArray<string>, secs: number): Promise<void> => {
  for (const key of keys) await page.keyboard.down(key)
  await advance(page, secs)
  for (const key of keys) await page.keyboard.up(key)
  await inTime(page, 5, ({ fall }) => fall.grounded, 'the player is on the ground')
  await advance(page, 0.5)
}

/** All the exhaustion since a start with no saturation: four points of it are one of hunger. */
const spent = (before: Vitals, after: Vitals): number =>
  (before.hungerPoints - after.hungerPoints) * 4 + after.exhaustion - before.exhaustion

const DRY = { hungerPoints: 20, saturation: 0, exhaustion: 0 } as const

test('H-02 running, jumping and mining make the player hungry', { tag: ['@catalog:t1/H-02'] }, async ({ page }) => {
  const cost = async (act: () => Promise<void>, stage: Partial<Stage> = {}): Promise<{ readonly spent: number; readonly blocks: number }> => {
    await open(page, { blocks: FIELD, vitals: DRY, ...stage })
    const before = await snapshot(page)
    await act()
    const after = await snapshot(page)
    return {
      spent: spent(before.vitals, after.vitals),
      blocks: Math.hypot(after.pose.feetPosition.x - before.pose.feetPosition.x, after.pose.feetPosition.z - before.pose.feetPosition.z),
    }
  }
  const still = await cost(() => hold(page, [], 3))
  expect.soft(still.spent, 'standing still costs nothing').toBeCloseTo(0, 3)
  const walk = await cost(() => hold(page, ['KeyW'], 3))
  expect.soft(walk.blocks, 'the walk went somewhere').toBeGreaterThan(8)
  expect.soft(walk.spent, 'walking costs nothing').toBeCloseTo(0, 3)

  // From the game's published table: 0.1 a block of running, 0.05 a jump, 0.2 a running jump, 0.005 a block mined.
  const run = await cost(() => hold(page, ['ControlLeft', 'KeyW'], 5))
  expect.soft(run.blocks, 'the run went somewhere').toBeGreaterThan(20)
  expect.soft(run.spent / run.blocks, `${run.spent.toFixed(3)} over ${run.blocks.toFixed(1)} blocks of running`).toBeCloseTo(0.1, 2)

  const jumps = 5
  const jump = await cost(async () => {
    for (let index = 0; index < jumps; index += 1) {
      await page.keyboard.down('Space')
      await inTime(page, 3, ({ fall }) => !fall.grounded, 'the jump leaves the ground')
      await page.keyboard.up('Space')
      await inTime(page, 3, ({ fall }) => fall.grounded, 'the jump lands')
    }
  })
  expect.soft(jump.spent / jumps, 'one jump on the spot').toBeCloseTo(0.05, 3)

  // Running costs by the block on the ground only, so from the last step before the jump until just before the
  // landing there is nothing but the jump.
  await open(page, { blocks: FIELD, vitals: DRY })
  await page.keyboard.down('ControlLeft')
  await page.keyboard.down('KeyW')
  await advance(page, 1)
  const flight = page.evaluate(async (secs) => {
    let ground: { readonly vitals: Vitals; readonly z: number } | undefined
    let last: { readonly vitals: Vitals; readonly z: number } | undefined
    let first: number | undefined
    for (;;) {
      const result = await window.__NERIMA_GAMES_QA__!.dispatch('gameplay', 'snapshot', null)
      if (result._tag === 'Failure') throw new Error(JSON.stringify(result.error))
      const { environmentalContact, fall, pose, vitals } = result.value as Snapshot
      first ??= environmentalContact.simulationElapsedSecs
      if (!fall.grounded) last = { vitals, z: pose.feetPosition.z }
      else if (last === undefined) ground = { vitals, z: pose.feetPosition.z }
      if ((last !== undefined && fall.grounded) || environmentalContact.simulationElapsedSecs >= first + secs) return { ground, last }
      await new Promise<void>((resolve) => { requestAnimationFrame(() => { resolve() }) })
    }
  }, 5)
  await page.keyboard.down('Space')
  await inTime(page, 3, ({ fall }) => !fall.grounded, 'the running jump leaves the ground')
  await page.keyboard.up('Space')
  const { ground, last } = await flight
  await page.keyboard.up('KeyW')
  await page.keyboard.up('ControlLeft')
  expect(ground, 'the run was on the ground').toBeDefined()
  expect(last, 'the jump was in the air').toBeDefined()
  expect.soft(ground!.z - last!.z, 'the blocks flown over').toBeGreaterThan(2)
  expect.soft(spent(ground!.vitals, last!.vitals), `one jump out of a run, over ${(ground!.z - last!.z).toFixed(1)} blocks`).toBeCloseTo(0.2, 1)

  const mined = 3
  const mining = await cost(async () => {
    for (let done = 1; done <= mined; done += 1) {
      await page.mouse.down()
      await expect(page.locator('#game-canvas')).toHaveAttribute('data-breaks-completed', String(done), { timeout: 60_000 })
      await page.mouse.up()
      await advance(page, 0.5)
    }
  }, { blocks: [...FIELD, ...box([8, 8], [GROUND + 1, GROUND + 1], [10, 12], 'dirt')] })
  expect.soft(mining.spent / mined, 'one block mined').toBeCloseTo(0.005, 3)
})

test('H-02 saturation goes before hunger', { tag: ['@catalog:t1/H-02'] }, async ({ page }) => {
  await open(page, { blocks: FIELD, vitals: { hungerPoints: 20, saturation: 1, exhaustion: 3.5 } })
  const run = async (done: (vitals: Vitals) => boolean): Promise<Vitals> => {
    await page.keyboard.down('ControlLeft')
    await page.keyboard.down('KeyW')
    const { vitals } = await within(page, 3, (value) => done(value.vitals), 'a short run')
    await page.keyboard.up('KeyW')
    await page.keyboard.up('ControlLeft')
    return vitals
  }
  const first = await run(({ saturation }) => saturation < 1)
  expect([first.hungerPoints, first.saturation], 'the first four points of exhaustion take saturation').toEqual([20, 0])

  await open(page, { blocks: FIELD, vitals: { hungerPoints: 20, saturation: 0, exhaustion: 3.5 } })
  const second = await run(({ hungerPoints }) => hungerPoints < 20)
  expect([second.hungerPoints, second.saturation], 'without saturation they take hunger').toEqual([19, 0])
})

// Hunger and saturation from the game's published food table.
const FOODS: ReadonlyArray<readonly [item: ItemType, hunger: number, saturation: number]> = [
  ['apple', 4, 2.4], ['baked_potato', 5, 6], ['beef', 3, 1.8], ['beetroot', 1, 1.2], ['beetroot_soup', 6, 7.2],
  ['bread', 5, 6], ['carrot', 3, 3.6], ['chicken', 2, 1.2], ['chorus_fruit', 4, 2.4], ['cod', 2, 0.4],
  ['cooked_beef', 8, 12.8], ['cooked_chicken', 6, 7.2], ['cooked_cod', 5, 6], ['cooked_mutton', 6, 9.6], ['cooked_porkchop', 8, 12.8],
  ['cooked_rabbit', 5, 6], ['cooked_salmon', 6, 9.6], ['cookie', 2, 0.4], ['dried_kelp', 1, 0.6], ['enchanted_golden_apple', 4, 9.6],
  ['glow_berries', 2, 0.4], ['golden_apple', 4, 9.6], ['golden_carrot', 6, 14.4], ['honey_bottle', 6, 1.2], ['melon_slice', 2, 1.2],
  ['mushroom_stew', 6, 7.2], ['mutton', 2, 1.2], ['poisonous_potato', 2, 1.2], ['porkchop', 3, 1.8], ['potato', 1, 0.6],
  ['pufferfish', 1, 0.2], ['pumpkin_pie', 8, 4.8], ['rabbit', 3, 1.8], ['rabbit_stew', 10, 12], ['rotten_flesh', 4, 0.8],
  ['salmon', 2, 0.4], ['spider_eye', 2, 3.2], ['sweet_berries', 2, 0.4], ['tropical_fish', 1, 0.2],
]
const FOODS_A_TEST = 13

const countOf = (value: Snapshot, item: string): number =>
  value.inventory.slots.reduce((total, slot) => total + (slot?.item === item ? slot.count : 0), 0)

/** Holds the right button toward the open sky until the item is gone, for at most four seconds. */
const consume = async (page: Page, item: ItemType): Promise<Snapshot> => {
  await page.mouse.down({ button: 'right' })
  const after = await within(page, 4, (value) => countOf(value, item) === 0, `${item} is used up`)
  await page.mouse.up({ button: 'right' })
  return after
}

for (let first = 0; first < FOODS.length; first += FOODS_A_TEST) {
  const foods = FOODS.slice(first, first + FOODS_A_TEST)
  test(`H-03 each food fills by its own amount: ${foods[0]![0]} to ${foods.at(-1)![0]}`, { tag: ['@catalog:t1/H-03'] }, async ({ page }) => {
    // Nine of twenty leaves room for the most filling food and for all its saturation.
    const hunger = 9
    for (const [item, filled, saturation] of foods) {
      await open(page, { blocks: FIELD, slots: [{ item }], pitch: 0.5, vitals: { hungerPoints: hunger, saturation: 0, exhaustion: 0 } })
      const { vitals, ...after } = await consume(page, item)
      expect.soft(countOf({ vitals, ...after }, item), `${item} is eaten`).toBe(0)
      expect.soft(vitals.hungerPoints, `hunger after ${item}`).toBe(hunger + filled)
      expect.soft(vitals.saturation, `saturation after ${item}`).toBeCloseTo(saturation, 1)
    }
  })
}

test('H-03 a full player eats nothing but the foods that are always eaten', { tag: ['@catalog:t1/H-03'] }, async ({ page }) => {
  for (const [item, left] of [['bread', 1], ['golden_apple', 0]] as const) {
    await open(page, { blocks: FIELD, slots: [{ item }], pitch: 0.5, vitals: { hungerPoints: 20, saturation: 0, exhaustion: 0 } })
    expect.soft(countOf(await consume(page, item), item), `${item} left in the hand of a full player`).toBe(left)
  }
})

test('S33 shows absorption after eating a golden apple', async ({ page }) => {
  await open(page, { blocks: FIELD, slots: [{ item: 'golden_apple' }], pitch: 0.5 })
  expect(countOf(await consume(page, 'golden_apple'), 'golden_apple')).toBe(0)
  await expect(page.locator('[data-screen="S33"][data-screen-state="absorption"]')).toBeVisible()
})

/** A lane one block wide with a wall behind the player, so that a zombie comes from the front. */
const LANE = [
  ...NEAR_FIELD,
  ...box([7, 7], [GROUND, GROUND + 2], [0, 14], 'stone'), ...box([9, 9], [GROUND, GROUND + 2], [0, 14], 'stone'),
  ...box([8, 8], [GROUND, GROUND + 2], [14, 14], 'stone'), ...box([8, 8], [GROUND, GROUND + 2], [0, 0], 'stone'),
]

test('H-07 armour takes damage off the same attack', { tag: ['@catalog:t1/H-07'] }, async ({ page }) => {
  const hurt = async (worn: NonNullable<Stage['worn']>): Promise<number> => {
    await open(page, {
      blocks: LANE, from: { x: 8.5, y: GROUND, z: 13.5 }, worn, ticks: MIDNIGHT,
      // Seventeen of twenty: too little for the health to come back by itself.
      vitals: { healthPoints: 20, hungerPoints: 17, saturation: 0 },
      mob: { kind: 'zombie', at: { x: 8.5, y: GROUND, z: 4.5 }, health: 20 },
    })
    const after = await inTime(page, 30, ({ vitals }) => vitals.healthPoints < 20, 'the zombie hits')
    return 20 - after.vitals.healthPoints
  }
  const bare = await hurt({})
  const chest = await hurt({ chest: 'iron_chestplate' })
  const full = await hurt({ head: 'iron_helmet', chest: 'iron_chestplate', legs: 'iron_leggings', feet: 'iron_boots' })
  // Armour points less half the damage, four percent each: 6 points and 15 against a hit of 3.
  expect(bare, 'a zombie on normal difficulty').toBeCloseTo(3, 1)
  expect.soft(chest, 'with an iron chestplate').toBeCloseTo(3 * (1 - 4.5 * 0.04), 1)
  expect.soft(full, 'with the whole iron set').toBeCloseTo(3 * (1 - 13.5 * 0.04), 1)
})

test('H-08 death shows its cause, drops items and experience, and allows respawn', { tag: ['@catalog:t1/H-08'] }, async ({ page }) => {
  const landing = box([15, 30], [GROUND - 61, GROUND - 61], [4, 22], 'stone')
  const bed: Vec = { x: 5.5, y: GROUND, z: 11.5 }
  await open(page, {
    blocks: [...NEAR_FIELD, ...landing, [5, GROUND, 11, 'bed']], from: { x: 5.5, y: GROUND, z: 13.5 }, ticks: MIDNIGHT,
    slots: [{ item: 'cobblestone', count: 8 }, { item: 'oak_planks', count: 4 }],
    vitals: { totalExperience: 52 },
  })
  await lookAtPoint(page, { ...bed, y: GROUND + 0.3 })
  await page.mouse.down({ button: 'right' })
  await page.mouse.up({ button: 'right' })
  await expect(page.locator('body')).toHaveAttribute('data-sleep-result', 'morning-skipped', { timeout: 60_000 })
  await ensurePointerLock(page)
  await lookAt(page, -Math.PI / 2, 0)
  await page.keyboard.down('KeyW')
  await inTime(page, 10, ({ pose }) => pose.feetPosition.y < GROUND - 1, 'the player falls')
  await page.keyboard.up('KeyW')
  const died = await inTime(page, 20, ({ dead, fall }) => dead || fall.grounded, 'the fall ends')
  expect(died.dead, 'the fall kills').toBe(true)
  await expect(page.locator('[data-mx-ui="death-cause"]')).toHaveText(/^高いところから落ちました（\d+ブロック）$/)
  const drops = died.entities.filter(({ kind }) => kind === 'dropped_item')
  for (const [item, count] of [['cobblestone', 8], ['oak_planks', 4]] as const) {
    expect(drops.filter((drop) => drop.item === item).reduce((sum, drop) => sum + (drop.count ?? 0), 0), `${item} drops`).toBe(count)
  }
  await page.locator('[data-mx-ui="respawn"]').click()
  const back = await until(page, ({ dead }) => !dead, 'the player comes back')
  expect(Math.hypot(back.pose.feetPosition.x - bed.x, back.pose.feetPosition.z - bed.z), 'back beside the bed').toBeLessThan(3)
  expect(Math.abs(back.pose.feetPosition.y - GROUND), 'at the height of the bed').toBeLessThan(2)
  expect(back.vitals.totalExperience, 'experience is lost').toBeLessThan(52)
  expect(back.inventory.slots.filter((slot) => slot !== null), 'the carried items stay at the death site').toHaveLength(0)
})

test('H-09 a player who has used a bed comes back beside it', { tag: ['@catalog:t1/H-09'] }, async ({ page }) => {
  const bed: Vec = { x: 5.5, y: GROUND, z: 11.5 }
  // Sixty blocks under the edge of the stage there is stone to land on.
  const landing = box([15, 30], [GROUND - 61, GROUND - 61], [4, 22], 'stone')
  await open(page, { blocks: [...NEAR_FIELD, ...landing, [5, GROUND, 11, 'bed']], from: { x: 5.5, y: GROUND, z: 13.5 }, ticks: MIDNIGHT })
  await lookAtPoint(page, { ...bed, y: GROUND + 0.3 })
  await page.mouse.down({ button: 'right' })
  await page.mouse.up({ button: 'right' })
  await expect(page.locator('body'), 'the bed is used').toHaveAttribute('data-sleep-result', /^(?:accepted|morning-skipped)$/u)
  await expect(page.locator('body'), 'the night is over').toHaveAttribute('data-sleep-result', 'morning-skipped', { timeout: 60_000 })

  await ensurePointerLock(page)
  await lookAt(page, -Math.PI / 2, 0)
  await page.keyboard.down('KeyW')
  await inTime(page, 10, ({ pose }) => pose.feetPosition.y < GROUND - 1, 'the player falls')
  await page.keyboard.up('KeyW')
  const died = await inTime(page, 20, ({ dead, fall }) => dead || fall.grounded, 'the fall ends')
  expect(died.dead, 'the fall kills').toBe(true)
  const from = died.pose.feetPosition
  expect(Math.hypot(from.x - bed.x, from.y - bed.y, from.z - bed.z), 'the player died away from the bed').toBeGreaterThan(20)

  await page.locator('[data-mx-ui="respawn"]').click()
  const back = await until(page, ({ dead }) => !dead, 'the player comes back')
  const { x, y, z } = back.pose.feetPosition
  expect(Math.hypot(x - bed.x, z - bed.z), `back at ${[x, y, z].map((value) => value.toFixed(1)).join(', ')}`).toBeLessThan(3)
  expect(Math.abs(y - GROUND), 'at the height of the bed').toBeLessThan(2)
})

const effectIn = (value: Snapshot, type: string): { readonly remainingSecs: number; readonly amplifier: number } | undefined =>
  value.statusEffects.effects.find((effect) => effect.type === type)

test('H-10 the time of an effect runs down on the HUD, and the effect ends', { tag: ['@catalog:t1/H-10'] }, async ({ page }) => {
  await open(page, { blocks: FIELD, effects: [{ type: 'speed', amplifier: 0, remainingSecs: 60 }, { type: 'haste', amplifier: 0, remainingSecs: 12 }] })
  const shown = page.locator('[data-mx-ui="status-effect"]:visible')
  await expect(shown, 'both effects are on the HUD').toHaveCount(2)
  const before = await snapshot(page)
  const after = await advance(page, 5)
  const passed = after.environmentalContact.simulationElapsedSecs - before.environmentalContact.simulationElapsedSecs
  expect(effectIn(before, 'speed')!.remainingSecs - effectIn(after, 'speed')!.remainingSecs, 'a second of effect a second').toBeCloseTo(passed, 1)

  const secsOf = (text: string): number => {
    const parts = text.match(/\d+/gu)?.map(Number) ?? []
    return parts.length === 2 ? parts[0]! * 60 + parts[1]! : parts[0] ?? Number.NaN
  }
  const now = await snapshot(page)
  const onHud = (await shown.locator('[data-mx-ui="status-effect-duration"]').allInnerTexts()).map(secsOf).sort((a, b) => b - a)
  for (const [index, type] of ['speed', 'haste'].entries()) {
    const left = effectIn(now, type)!.remainingSecs
    expect(Math.abs(onHud[index]! - left), `the HUD shows ${onHud.join(' and ')} s, with ${left.toFixed(1)} s of ${type} left`).toBeLessThanOrEqual(2)
  }

  const ended = await within(page, 15, (value) => effectIn(value, 'haste') === undefined, 'the shorter effect ends')
  expect(ended.statusEffects.effects.map(({ type }) => type), 'only the longer effect is left').toEqual(['speed'])
  await expect(shown, 'the HUD drops it too').toHaveCount(1)
})

test('H-10 a second potion renews, strengthens and never weakens an effect', { tag: ['@catalog:t1/H-10'] }, async ({ page }) => {
  // Swiftness lasts three minutes, and swiftness II a minute and a half.
  for (const [active, potion, amplifier, remainingSecs] of [
    [{ amplifier: 0, remainingSecs: 20 }, 'potion_of_swiftness', 0, 180],
    [{ amplifier: 0, remainingSecs: 20 }, 'potion_of_swiftness_ii', 1, 90],
    [{ amplifier: 1, remainingSecs: 60 }, 'potion_of_swiftness', 1, 60],
  ] as const) {
    await open(page, { blocks: FIELD, pitch: 0.5, slots: [{ item: potion }], effects: [{ type: 'speed', ...active }] })
    const after = await consume(page, potion)
    const what = `${potion} on speed ${String(active.amplifier + 1)} with ${String(active.remainingSecs)} s left`
    expect.soft(countOf(after, potion), `${what} is drunk`).toBe(0)
    const speed = effectIn(after, 'speed')
    expect.soft(speed?.amplifier, `the level after ${what}`).toBe(amplifier)
    expect.soft(speed?.remainingSecs, `the time after ${what}`).toBeGreaterThan(remainingSecs - 6)
    expect.soft(speed?.remainingSecs, `the time after ${what}`).toBeLessThanOrEqual(remainingSecs)
  }
})

test('H-11 a kill gives experience that is drawn in and raises the level', { tag: ['@catalog:t1/H-11'] }, async ({ page }) => {
  // Fifty-five points are level five. A zombie gives five. It is shut in a cell that is open below its head:
  // an orb gets out, the zombie does not, and the player strikes it from where no orb is touched.
  const target: Vec = { x: 8.5, y: GROUND, z: 10.5 }
  const cell = [...box([8, 8], [GROUND, GROUND + 1], [9, 9], 'stone'), ...box([8, 8], [GROUND + 1, GROUND + 1], [11, 11], 'stone')]
  await open(page, {
    // The click that captures the pointer goes to the sky.
    blocks: [...LANE, ...cell], from: { x: 8.5, y: GROUND, z: 13.2 }, pitch: 1, ticks: MIDNIGHT, slots: [{ item: 'iron_sword' }],
    vitals: { totalExperience: 52 }, mob: { kind: 'zombie', at: target, health: 1 },
  })
  const level = page.locator('[data-mx-ui="experience-level"]')
  await expect(level, 'the level before').toHaveText('4')
  await lookAt(page, 0, -Math.atan(0.58))
  const before = await advance(page, 0.5)
  const zombie = before.entities.find(({ id }) => id === 'target')
  expect(before.pose.feetPosition.z - (zombie?.feetPosition.z ?? 0), 'the zombie is out of touch').toBeGreaterThan(2)
  const orbs = page.evaluate(async (secs) => {
    let seen = 0
    let first: number | undefined
    for (;;) {
      const result = await window.__NERIMA_GAMES_QA__!.dispatch('gameplay', 'snapshot', null)
      if (result._tag === 'Failure') throw new Error(JSON.stringify(result.error))
      const { entities, environmentalContact, vitals } = result.value as Snapshot
      seen = Math.max(seen, entities.filter(({ kind }) => kind === 'experience_orb').length)
      first ??= environmentalContact.simulationElapsedSecs
      if (vitals.totalExperience > 52 || environmentalContact.simulationElapsedSecs >= first + secs) return seen
      await new Promise<void>((resolve) => { requestAnimationFrame(() => { resolve() }) })
    }
  }, 8)
  await page.mouse.down()
  await page.mouse.up()
  await inTime(page, 3, ({ entities }) => !entities.some(({ id }) => id === 'target'), 'the zombie is dead')
  expect(await orbs, 'an experience orb was in the world').toBeGreaterThan(0)
  // The player has not taken a step: the orb came over by itself.
  const after = await advance(page, 3)
  expect(after.vitals.totalExperience, 'five points of experience').toBe(57)
  expect(after.entities.filter(({ kind }) => kind === 'experience_orb'), 'the orb is gone').toEqual([])
  await expect(level, 'the level after').toHaveText('5')
})

import { expect, type Page } from '@playwright/test'
import { EnchantmentLevel, type BlockType, type ItemType } from '@nerima-games/mc-kernel'
import {
  EntityKind, INVENTORY_SLOT_COUNT, durabilityForItem, equip, equipmentItem, itemStack, storageFromInventory, type EquipmentSlot,
} from '@nerima-games/mc-sim'
import { encodeEnchantedItem, initialBehaviourOfKind, SHIELD_BLOCKING_DELAY_TICKS, type EnchantmentId } from '@nerima-games/mx-gameplay'
import { Result } from 'effect'

import type { SessionState } from '../../../../apps/web/session-persistence'
import { savedWorld, type SlotSpec } from '../../../../test/fixtures/catalog-save'
import { lookAt } from '../../../drivers/input'
import { anglesTo, ensurePointerLock } from '../../../drivers/navigate'
import { observe } from '../../../drivers/observe'
import { readFixture } from '../../../helpers/open-fixture'
import { waitForSimulationProgress } from '../../../helpers/simulation-wait'
import { test } from '../../cases/measured'
import { readSave } from '../read-save'
import { openScene } from '../save-fixture'
import { waitForWorld } from '../sky-scene'

/** The top of the stage floor: high enough that only sky is around it. */
const GROUND = 200
const MIDNIGHT = 0

type Vec = { readonly x: number; readonly y: number; readonly z: number }
type Placed = readonly [x: number, y: number, z: number, block: BlockType]
type Snapshot = {
  readonly pose: { readonly feetPosition: Vec; readonly yawRadians: number }
  readonly shieldRaised: boolean
  readonly shieldUseHeld: boolean
  readonly shieldRaisedAtTick: number | null
  readonly gameplayTick: number
  readonly inventory: { readonly equipment: { readonly offhand: { readonly durability: { readonly current: number } | null } | null } }
  readonly environmentalContact: { readonly simulationElapsedSecs: number }
  readonly fall: { readonly grounded: boolean }
  readonly vitals: { readonly healthPoints: number }
  readonly entities: ReadonlyArray<{ readonly id: string; readonly kind: string; readonly feetPosition: Vec; readonly healthPoints: number }>
}
type Sample = {
  readonly secs: number
  readonly player: Vec
  readonly grounded: boolean
  readonly health: number
  readonly yawRadians: number
  readonly shieldRaised: boolean
  readonly shieldUseHeld: boolean
  readonly shieldRaisedAtTick: number | null
  readonly tick: number
  readonly afterArrival: boolean
  readonly shieldDurability: number | null
  /** Absent once the mob has left the world. */
  readonly mob?: { readonly at: Vec; readonly health: number }
}

test.use({ viewport: { width: 640, height: 360 } })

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

/** No part of it is 24 blocks from where a player stands: at night other mobs would come there. */
const FIELD = box([2, 14], [GROUND - 1, GROUND - 1], [-10, 15], 'stone')

/** Three walls around one cell. The skeleton may come out to the player: a hit from the ground reaches it there too. */
const TARGET: Vec = { x: 8.5, y: GROUND, z: 6.5 }
const POCKET = [
  ...FIELD,
  ...box([7, 7], [GROUND, GROUND + 1], [5, 7], 'stone'),
  ...box([9, 9], [GROUND, GROUND + 1], [5, 7], 'stone'),
  ...box([8, 8], [GROUND, GROUND + 1], [5, 5], 'stone'),
]
const STRIKER: Vec = { x: 8.5, y: GROUND, z: 8.7 }
/** An aim that crosses the target from the ground. */
const STRIKE_PITCH = -Math.atan(0.44)

type Worn = { readonly item: ItemType; readonly enchantments?: SlotSpec['enchantments'] }
type Stage = {
  readonly blocks: ReadonlyArray<Placed>
  readonly from?: Vec
  readonly yaw?: number
  readonly pitch?: number
  readonly slots?: ReadonlyArray<SlotSpec & { readonly uses?: number }>
  readonly worn?: Partial<Record<EquipmentSlot, Worn>>
  readonly mob?: { readonly kind: 'skeleton' | 'zombie' | 'zombified_piglin'; readonly at: Vec; readonly health?: number }
}

const encoded = (item: ItemType, enchantments: NonNullable<SlotSpec['enchantments']>, durability: ReturnType<typeof durabilityForItem>): string => {
  const result = encodeEnchantedItem({
    item,
    durability,
    enchantments: Object.entries(enchantments).map(([id, level]) => ({ id: id as EnchantmentId, level: Result.getOrThrow(EnchantmentLevel.result(level)) })),
  })
  if (!result.ok) throw new Error(`${item}: ${result.issues.map((issue) => issue.reason).join(', ')}`)
  return result.encoded
}

/** What the player carries and wears, with the enchantments the host keeps beside the stacks. */
const loadout = ({ slots = [], worn = {} }: Stage): Pick<SessionState, 'storage' | 'workstations'> => {
  const stacks = slots.map(({ item, count }) => Result.getOrThrow(itemStack(item as never, count ?? 1)))
  const carried = storageFromInventory({ slots: Array.from({ length: INVENTORY_SLOT_COUNT }, (_, index) => stacks[index]) })
  const inventoryDurability = carried.inventoryDurability.map((durability, index) => {
    const uses = slots[index]?.uses
    return uses === undefined || durability === null || durability === undefined ? durability : { ...durability, current: uses }
  })
  const enchantedItems: Record<string, string> = {}
  slots.forEach(({ item, enchantments }, index) => {
    if (enchantments !== undefined) enchantedItems[String(index)] = encoded(item, enchantments, inventoryDurability[index] ?? null)
  })
  let { equipment } = carried
  for (const [slot, { item, enchantments }] of Object.entries(worn) as ReadonlyArray<[EquipmentSlot, Worn]>) {
    const durability = durabilityForItem(item)
    equipment = equip(equipment, slot, Result.getOrThrow(equipmentItem(Result.getOrThrow(itemStack(item as never, 1)), durability))).equipment
    if (enchantments !== undefined) enchantedItems[`equipment:${slot}`] = encoded(item, enchantments, durability)
  }
  return {
    storage: { ...carried, inventoryDurability, equipment },
    workstations: { enchantmentSeed: 1, customNames: {}, respawn: null, enchantedItems },
  }
}

const snapshot = (page: Page): Promise<Snapshot> => observe<Snapshot>(page, 'gameplay.snapshot')

const show = async (page: Page, stage: Stage): Promise<void> => {
  const base = readFixture('F01')
  const { state } = savedWorld(base.records, base.sessionId)
  const { mob } = stage
  await openScene(page, 'F01', {
    blocks: stage.blocks.map(([x, y, z, block]) => ({ dimension: 'overworld', at: { x, y, z }, block })),
    state: {
      ...loadout(stage),
      player: { feetPosition: stage.from ?? STRIKER, yawRadians: stage.yaw ?? 0, pitchRadians: stage.pitch ?? 0 },
      time: { ...state.time, ticks: MIDNIGHT },
      // Seventeen of twenty: too little for the health to come back by itself.
      vitals: { ...state.vitals, hungerPoints: 17, saturation: 0 } as SessionState['vitals'],
      entities: {
        overworld: {
          entities: mob === undefined ? [] : [{
            id: 'target', kind: mob.kind, feetPosition: mob.at, healthPoints: mob.health ?? 20, behaviour: initialBehaviourOfKind(EntityKind(mob.kind)),
          }],
          nextSerial: 1,
        },
        nether: { entities: [], nextSerial: 0 },
        end: { entities: [], nextSerial: 0 },
      } as unknown as SessionState['entities'],
    },
  })
  await waitForWorld(page)
}

const until = (page: Page, done: (value: Snapshot) => boolean, description: string): Promise<Snapshot> =>
  waitForSimulationProgress(
    page,
    async () => ({ frames: Number(await page.locator('body').getAttribute('data-frames')), value: await snapshot(page) }),
    done,
    { description, frameStallTimeoutMs: 20_000 },
  )

/** Waits on the simulation's own clock, so a slow renderer never changes what a test measures. */
const advance = async (page: Page, secs: number): Promise<Snapshot> => {
  const target = (await snapshot(page)).environmentalContact.simulationElapsedSecs + secs
  return until(page, (value) => value.environmentalContact.simulationElapsedSecs >= target, `${String(secs)} simulated seconds`)
}

/** Waits until `done` holds, and fails once `secs` simulated seconds have passed without it. */
const inTime = async (page: Page, secs: number, done: (value: Snapshot) => boolean, description: string): Promise<Snapshot> => {
  const limit = (await snapshot(page)).environmentalContact.simulationElapsedSecs + secs
  const value = await until(page, (now) => done(now) || now.environmentalContact.simulationElapsedSecs >= limit, description)
  expect(done(value), `${description} within ${String(secs)} simulated seconds`).toBe(true)
  return value
}

/** The player and the target after every rendered frame for `secs` simulated seconds. Only reads the game. */
const record = (page: Page, secs: number, waitForArrival = false): Promise<ReadonlyArray<Sample>> =>
  page.evaluate(async ({ span, waitForArrival: wait }) => {
    const transport = window.__NERIMA_GAMES_QA__
    if (transport === undefined) throw new Error('missing QA transport')
    const samples: Sample[] = []
    let started: number | undefined
    for (;;) {
      const result = await transport.dispatch('gameplay', 'snapshot', null)
      if (result._tag === 'Failure') throw new Error(JSON.stringify(result.error))
      const { pose, environmentalContact, fall, vitals, entities, shieldRaised, shieldUseHeld, shieldRaisedAtTick, gameplayTick, inventory } = result.value as Snapshot
      const secsNow = environmentalContact.simulationElapsedSecs
      const target = entities.find(({ id }) => id === 'target')
      if (started === undefined && (!wait || (target !== undefined && Math.abs(target.feetPosition.z - pose.feetPosition.z) < 2))) {
        started = secsNow
      }
      if (samples.at(-1)?.secs !== secsNow) {
        samples.push({
          secs: secsNow, player: pose.feetPosition, grounded: fall.grounded, health: vitals.healthPoints,
          yawRadians: pose.yawRadians, shieldRaised, shieldUseHeld, shieldRaisedAtTick, tick: gameplayTick, afterArrival: started !== undefined,
          shieldDurability: inventory.equipment.offhand?.durability?.current ?? null,
          ...(target === undefined ? {} : { mob: { at: target.feetPosition, health: target.healthPoints } }),
        })
      }
      if (started === undefined && secsNow >= samples[0]!.secs + 30) throw new Error('the zombie did not arrive within 30 simulated seconds')
      if (started !== undefined && secsNow >= started + span) return samples
      await new Promise<void>((resolve) => { requestAnimationFrame(() => { resolve() }) })
    }
  }, { span: secs, waitForArrival })

const press = async (page: Page): Promise<void> => {
  await page.mouse.down()
  await page.mouse.up()
}

const mobHealth = async (page: Page): Promise<number> =>
  (await snapshot(page)).entities.find(({ id }) => id === 'target')?.healthPoints ?? 0

/** Longer than the slowest weapon needs to be ready again. */
const READY_SECS = 2.5

/** Stands before the target with a full charge. The click that locks the pointer goes the other way. */
const openToStrike = async (page: Page, stage: Stage, pitch = STRIKE_PITCH): Promise<void> => {
  await show(page, { ...stage, yaw: Math.PI })
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-player-grounded', 'true')
  await ensurePointerLock(page)
  await lookAt(page, 0, pitch)
  await advance(page, READY_SECS)
}

const SKELETON = { kind: 'skeleton', at: TARGET } as const

/** The health one full-charge hit takes from a skeleton. */
const hitWith = async (page: Page, slots: Stage['slots']): Promise<number> => {
  await openToStrike(page, { blocks: POCKET, slots: slots ?? [], mob: SKELETON })
  const before = await mobHealth(page)
  await press(page)
  await advance(page, 0.5)
  return before - await mobHealth(page)
}

// Attack damage from the game's published tables: a full-charge hit by a player with no effects.
const DAMAGE: ReadonlyArray<readonly [ItemType | null, number]> = [
  [null, 1],
  ['wooden_sword', 4], ['gold_sword', 4], ['stone_sword', 5], ['iron_sword', 6], ['diamond_sword', 7], ['netherite_sword', 8],
  ['wooden_axe', 7], ['gold_axe', 7], ['stone_axe', 9], ['iron_axe', 9], ['diamond_axe', 9], ['netherite_axe', 10],
  ['wooden_pickaxe', 2], ['gold_pickaxe', 2], ['stone_pickaxe', 3], ['iron_pickaxe', 4], ['diamond_pickaxe', 5], ['netherite_pickaxe', 6],
  ['wooden_shovel', 2.5], ['gold_shovel', 2.5], ['stone_shovel', 3.5], ['iron_shovel', 4.5], ['diamond_shovel', 5.5], ['netherite_shovel', 6.5],
  ['wooden_hoe', 1], ['gold_hoe', 1], ['stone_hoe', 1], ['iron_hoe', 1], ['diamond_hoe', 1], ['netherite_hoe', 1],
]

test('I-01 each weapon deals its own damage', { tag: ['@catalog:t1/I-01'] }, async ({ page }) => {
  for (const [weapon, damage] of DAMAGE) {
    expect.soft(await hitWith(page, weapon === null ? [] : [{ item: weapon }]), weapon ?? 'bare hand').toBeCloseTo(damage, 1)
  }
})

test('I-02 a second hit before the weapon is ready does less', { tag: ['@catalog:t1/I-02'] }, async ({ page }) => {
  // An axe of iron needs 1.1 s. After 0.6 s the target can be hurt again and the axe is not ready.
  const secondHit = async (pause: number): Promise<number> => {
    await openToStrike(page, { blocks: POCKET, slots: [{ item: 'iron_axe' }], mob: SKELETON })
    await press(page)
    await advance(page, pause)
    const between = await mobHealth(page)
    expect(between, 'the first hit landed').toBeLessThan(20)
    await press(page)
    await advance(page, 0.4)
    return between - await mobHealth(page)
  }
  const rested = await secondHit(READY_SECS)
  const hurried = await secondHit(0.55)
  expect(rested, 'after a pause the axe is at full strength').toBeCloseTo(9, 1)
  expect(hurried, 'the hurried hit lands').toBeGreaterThan(0)
  expect(hurried, 'the hurried hit is weaker').toBeLessThan(rested * 0.95)
})

/**
 * A hole one block deep under a low ceiling, so a mob in it can neither walk nor climb out: a player who jumps
 * over a mob that has come close looks past it. The aim meets the mob from 0.2 to 1.1 blocks up in the jump.
 */
const HOLE: Vec = { x: 8.5, y: GROUND - 1, z: 6.5 }
const HOLE_BLOCKS: ReadonlyArray<Placed> = [
  ...FIELD.filter(([x, , z]) => x !== 8 || z !== 6),
  [8, GROUND - 2, 6, 'stone'],
  [8, GROUND + 1, 6, 'stone'],
]
const HOLE_PITCH = -Math.atan(5)

test('I-03 a hit while falling does one and a half times the damage', { tag: ['@catalog:t1/I-03'] }, async ({ page }) => {
  const slots = [{ item: 'stone_sword' }] as const
  const standing = await hitWith(page, slots)
  expect(standing, 'on the ground').toBeCloseTo(5, 1)
  let falling: number | undefined
  const tries: string[] = []
  // The jump key stays down, so the player keeps jumping. The way down lasts half a second and the click takes
  // a few frames to arrive: click a little sooner or later until one lands in it.
  for (const delay of [0.4, 0.3, 0.5, 0.2, 0.6, 0.1, 0]) {
    await openToStrike(page, { blocks: HOLE_BLOCKS, slots, mob: { kind: 'skeleton', at: HOLE }, from: { x: 8.5, y: GROUND, z: 7.35 } }, HOLE_PITCH)
    const before = await mobHealth(page)
    const recording = record(page, 1.5)
    await page.keyboard.down('Space')
    await page.evaluate(async (secs) => {
      let left: number | undefined
      let since: number | undefined
      for (;;) {
        const result = await window.__NERIMA_GAMES_QA__!.dispatch('gameplay', 'snapshot', null)
        if (result._tag === 'Failure') throw new Error(JSON.stringify(result.error))
        const { fall, environmentalContact } = result.value as Snapshot
        const now = environmentalContact.simulationElapsedSecs
        since ??= now
        if (!fall.grounded) left ??= now
        if ((left !== undefined && now >= left + secs) || now >= since + 1) return
        await new Promise<void>((resolve) => { requestAnimationFrame(() => { resolve() }) })
      }
    }, delay)
    await press(page)
    await page.keyboard.up('Space')
    const samples = await recording
    const hit = samples.findIndex(({ mob }) => (mob?.health ?? 0) < before)
    const around = samples.slice(Math.max(0, hit - 2), hit + 1)
    tries.push(`${String(delay)} s: ${hit < 0 ? `no hit, the mob ${((samples.at(-1)?.mob?.at.y ?? 0) - GROUND).toFixed(2)} up at the end` : around.map(({ player, grounded }) => `${(player.y - GROUND).toFixed(2)}${grounded ? ' on the ground' : ''}`).join(', ')}`)
    // Struck while falling: the feet are in the air and go down in every frame around the hit.
    if (around.length === 3 && around.every(({ player, grounded }, index) => !grounded && (index === 0 || player.y < around[index - 1]!.player.y))) {
      falling = before - (samples[hit]!.mob?.health ?? 0)
      break
    }
  }
  expect(falling, `a hit was struck while falling; the height of the feet around each hit: ${tries.join('; ')}`).toBeDefined()
  expect(falling! / standing, `${String(falling)} in the air, ${String(standing)} on the ground`).toBeCloseTo(1.5, 1)
})

/** How far one hit throws a mob that stands still until it is hurt, and to which side. */
const thrown = async (page: Page, running: boolean, enchantments?: SlotSpec['enchantments']): Promise<{ readonly back: number; readonly aside: number }> => {
  const at: Vec = { x: 8.5, y: GROUND, z: -4.5 }
  await openToStrike(page, {
    blocks: FIELD,
    from: { ...at, z: at.z + (running ? 8 : 2.2) },
    slots: [{ item: 'wooden_sword', ...(enchantments === undefined ? {} : { enchantments }) }],
    mob: { kind: 'zombified_piglin', at },
  }, running ? -0.25 : STRIKE_PITCH)
  const recording = record(page, running ? 4 : 1.5)
  if (running) {
    await page.keyboard.down('ControlLeft')
    await page.keyboard.down('KeyW')
    await page.evaluate(async (z) => {
      let last: number | undefined
      for (;;) {
        const result = await window.__NERIMA_GAMES_QA__!.dispatch('gameplay', 'snapshot', null)
        if (result._tag === 'Failure') throw new Error(JSON.stringify(result.error))
        const { pose, environmentalContact } = result.value as Snapshot
        last ??= environmentalContact.simulationElapsedSecs + 3
        if (pose.feetPosition.z - z < 2.9 || environmentalContact.simulationElapsedSecs >= last) return
        await new Promise<void>((resolve) => { requestAnimationFrame(() => { resolve() }) })
      }
    }, at.z)
  }
  await press(page)
  await page.keyboard.up('KeyW')
  await page.keyboard.up('ControlLeft')
  const samples = await recording
  const hit = samples.findIndex(({ mob }) => mob !== undefined && mob.health < 20)
  expect(hit, 'the hit landed').toBeGreaterThan(0)
  const from = samples[hit - 1]!.mob!.at
  const after = samples.slice(hit).filter(({ secs, mob }) => mob !== undefined && secs <= samples[hit]!.secs + 0.5).map(({ mob }) => mob!.at)
  const farthest = after.reduce((best, here) => (here.z < best.z ? here : best), from)
  return { back: from.z - farthest.z, aside: Math.abs(farthest.x - from.x) }
}

test('I-04 a hit throws the mob back, and farther from a run', { tag: ['@catalog:t1/I-04'] }, async ({ page }) => {
  const standing = await thrown(page, false)
  // The mob stands still until the hit, and then comes toward the player: any way back is the hit's.
  expect(standing.back, 'away from a standing player').toBeGreaterThan(0.1)
  expect(standing.aside, 'straight back').toBeLessThan(standing.back)
  const running = await thrown(page, true)
  expect(running.back, `from a run, against ${standing.back.toFixed(2)} standing`).toBeGreaterThan(standing.back + 0.1)
})

/** A lane one block wide with a wall behind the player, so that a zombie comes from one side only. */
const LANE = [
  ...FIELD,
  ...box([7, 7], [GROUND, GROUND + 2], [0, 14], 'stone'), ...box([9, 9], [GROUND, GROUND + 2], [0, 14], 'stone'),
  ...box([8, 8], [GROUND, GROUND + 2], [14, 14], 'stone'), ...box([8, 8], [GROUND, GROUND + 2], [0, 0], 'stone'),
]
const LANE_END: Vec = { x: 8.5, y: GROUND, z: 13.5 }
const ZOMBIE = { kind: 'zombie', at: { x: 8.5, y: GROUND, z: 2.5 } } as const

/** The separate losses of health in a recording. */
const lossesIn = (samples: ReadonlyArray<Sample>): ReadonlyArray<number> =>
  samples.slice(1).map((sample, index) => samples[index]!.health - sample.health).filter((loss) => loss > 0)

test('I-06 a raised shield stops hits from the front and not from behind', { tag: ['@catalog:t1/I-06'] }, async ({ page }) => {
  const losses = async (raised: boolean, facing: boolean): Promise<ReadonlyArray<number>> => {
    await show(page, { blocks: LANE, from: LANE_END, yaw: facing ? 0 : Math.PI, worn: { offhand: { item: 'shield' } }, mob: ZOMBIE })
    await ensurePointerLock(page)
    // A button pressed before the page hears that the pointer is locked is never counted as held.
    await advance(page, 0.5)
    if (raised) await page.mouse.down({ button: 'right' })
    const samples = await record(page, 5, true)
    if (raised) await page.mouse.up({ button: 'right' })
    if (raised && facing) {
      for (let index = 1; index < samples.length; index += 1) {
        const before = samples[index - 1]!
        const after = samples[index]!
        if (after.health >= before.health) continue
        const diagnostic = JSON.stringify({ before, after })
        expect(after.tick - before.tick, `adjacent damage tick: ${diagnostic}`).toBe(1)
        expect(after.shieldUseHeld, `use held at damage: ${diagnostic}`).toBe(true)
        expect(after.shieldRaised, `shield raised at damage: ${diagnostic}`).toBe(true)
        expect(after.shieldRaisedAtTick, `raise tick at damage: ${diagnostic}`).not.toBeNull()
        if (after.shieldRaisedAtTick !== null) {
          expect(before.tick - after.shieldRaisedAtTick, `shield activation at damage: ${diagnostic}`).toBeGreaterThanOrEqual(SHIELD_BLOCKING_DELAY_TICKS)
        }
        expect(after.mob, `attacker at damage: ${diagnostic}`).toBeDefined()
        if (after.mob !== undefined) {
          const dx = after.mob.at.x - after.player.x
          const dz = after.mob.at.z - after.player.z
          expect(-Math.sin(after.yawRadians) * dx - Math.cos(after.yawRadians) * dz, `attacker in front: ${diagnostic}`).toBeGreaterThan(0)
        }
      }
      expect(samples.some((sample) => sample.shieldUseHeld && sample.shieldRaised && sample.shieldRaisedAtTick !== null
        && sample.tick - 1 - sample.shieldRaisedAtTick >= SHIELD_BLOCKING_DELAY_TICKS), 'shield becomes active').toBe(true)
      expect(samples[0]!.shieldDurability, 'initial shield durability').not.toBeNull()
      expect(samples.at(-1)!.shieldDurability!, 'a frontal hit wears the shield').toBeLessThan(samples[0]!.shieldDurability!)
    }
    return lossesIn(raised && facing ? samples : samples.filter((sample) => sample.afterArrival))
  }
  expect((await losses(false, true)).length, 'the zombie hits a player whose shield is down').toBeGreaterThan(0)
  expect((await losses(true, false)).length, 'the zombie hits the back').toBeGreaterThan(0)
  expect(await losses(true, true), 'nothing gets through from the front').toEqual([])
})

test('I-07 sharpness and smite add damage', { tag: ['@catalog:t1/I-07'] }, async ({ page }) => {
  const plain = await hitWith(page, [{ item: 'stone_sword' }])
  // Sharpness adds half a point a level and another half; smite two and a half a level on the undead.
  expect.soft(await hitWith(page, [{ item: 'stone_sword', enchantments: { sharpness: 5 } }]) - plain, 'sharpness V').toBeCloseTo(3, 1)
  expect.soft(await hitWith(page, [{ item: 'stone_sword', enchantments: { smite: 4 } }]) - plain, 'smite IV on a skeleton').toBeCloseTo(10, 1)
})

test('I-07 fire aspect sets the target on fire', { tag: ['@catalog:t1/I-07'] }, async ({ page }) => {
  const lost = async (enchantments: NonNullable<SlotSpec['enchantments']>): Promise<{ readonly total: number; readonly afterHit: number }> => {
    await openToStrike(page, { blocks: POCKET, slots: [{ item: 'wooden_sword', enchantments }], mob: SKELETON })
    const before = await mobHealth(page)
    await press(page)
    await advance(page, 0.5)
    const struck = await mobHealth(page)
    await advance(page, 5.5)
    const end = await mobHealth(page)
    return { total: before - end, afterHit: struck - end }
  }
  // Unbreaking changes nothing about a hit. Fire aspect I burns for four seconds, a point a second.
  const lit = await lost({ fire_aspect: 1 })
  const plain = await lost({ unbreaking: 1 })
  const burnt = lit.total - plain.total
  expect(burnt, 'the damage of the fire').toBeGreaterThanOrEqual(3)
  expect(burnt, 'the damage of the fire').toBeLessThanOrEqual(4)
  expect(lit.afterHit - plain.afterHit, 'the target goes on burning after the hit').toBeGreaterThanOrEqual(2)
})

test('I-07 knockback throws the target farther', { tag: ['@catalog:t1/I-07'] }, async ({ page }) => {
  const plain = await thrown(page, false)
  const enchanted = await thrown(page, false, { knockback: 2 })
  expect(enchanted.back, `with knockback II, against ${plain.back.toFixed(2)} without`).toBeGreaterThan(plain.back + 0.3)
})

test('I-07 power makes an arrow stronger', { tag: ['@catalog:t1/I-07'] }, async ({ page }) => {
  const shot = async (enchantments?: SlotSpec['enchantments']): Promise<number> => {
    // A skeleton walks off from a player this far away. A zombified piglin stands still until it is hurt.
    const from: Vec = { x: 8.5, y: GROUND, z: 12.5 }
    await openToStrike(page, {
      blocks: FIELD,
      from,
      slots: [{ item: 'bow', ...(enchantments === undefined ? {} : { enchantments }) }, { item: 'arrow', count: 8 }],
      mob: { kind: 'zombified_piglin', at: TARGET },
    }, anglesTo(from, { ...TARGET, y: GROUND + 1.1 }).pitch)
    const before = await mobHealth(page)
    await page.mouse.down({ button: 'right' })
    await advance(page, 1.5)
    await page.mouse.up({ button: 'right' })
    await advance(page, 1)
    const after = await mobHealth(page)
    // A dead target would hide how much too strong the arrow was.
    expect(after, 'the target outlives the arrow').toBeGreaterThan(0)
    return before - after
  }
  const plain = await shot()
  expect(plain, 'the arrow hits').toBeGreaterThan(0)
  // A quarter more for each level and another quarter: power III doubles it.
  const powered = await shot({ power: 3 })
  expect(powered / plain, `${String(powered)} with power III, ${String(plain)} without`).toBeCloseTo(2, 0)
  expect(powered, 'stronger by more than rounding').toBeGreaterThan(plain * 1.75)
})

const ARMOUR = { head: 'iron_helmet', chest: 'iron_chestplate', legs: 'iron_leggings', feet: 'iron_boots' } as const

test('I-07 protection takes damage off a hit', { tag: ['@catalog:t1/I-07'] }, async ({ page }) => {
  const hurt = async (enchantments?: SlotSpec['enchantments']): Promise<number> => {
    const worn = Object.fromEntries(Object.entries(ARMOUR).map(([slot, item]) => [slot, { item, ...(enchantments === undefined ? {} : { enchantments }) }]))
    await show(page, { blocks: LANE, from: LANE_END, worn, mob: ZOMBIE })
    const before = await snapshot(page)
    const after = await inTime(page, 30, ({ vitals }) => vitals.healthPoints < before.vitals.healthPoints, 'the zombie hits')
    return before.vitals.healthPoints - after.vitals.healthPoints
  }
  const plain = await hurt()
  const warded = await hurt({ protection: 4 })
  // Four percent a level and a piece: protection IV on four pieces takes 64% off.
  expect(warded / plain, `${String(warded)} with protection IV, ${String(plain)} without`).toBeCloseTo(0.36, 1)
})

test('I-07 feather falling softens a fall', { tag: ['@catalog:t1/I-07'] }, async ({ page }) => {
  const fall = async (enchantments?: SlotSpec['enchantments']): Promise<number> => {
    await show(page, {
      blocks: FIELD,
      from: { ...STRIKER, y: GROUND + 13 },
      worn: { feet: { item: 'iron_boots', ...(enchantments === undefined ? {} : { enchantments }) } },
    })
    const landed = await inTime(page, 10, ({ fall: { grounded }, vitals }) => grounded && vitals.healthPoints < 20, 'the player lands')
    return 20 - landed.vitals.healthPoints
  }
  const plain = await fall()
  expect(plain, 'thirteen blocks, three of them free').toBeCloseTo(10, 0)
  // Twelve percent a level: feather falling IV takes 48% off.
  const softened = await fall({ feather_falling: 4 })
  expect(softened / plain, `${String(softened)} with feather falling IV, ${String(plain)} without`).toBeCloseTo(0.52, 1)
})

test('I-07 mending repairs the held tool with experience', { tag: ['@catalog:t1/I-07'] }, async ({ page }) => {
  const usesAfterKill = async (enchantments?: SlotSpec['enchantments']): Promise<number> => {
    await openToStrike(page, {
      blocks: POCKET,
      slots: [{ item: 'iron_pickaxe', uses: 100, ...(enchantments === undefined ? {} : { enchantments }) }],
      mob: { ...SKELETON, health: 1 },
    })
    await press(page)
    await inTime(page, 5, ({ entities }) => !entities.some(({ id }) => id === 'target'), 'the skeleton dies')
    // Up to the pocket, where the experience is.
    await page.keyboard.down('KeyW')
    await advance(page, 2)
    await page.keyboard.up('KeyW')
    await advance(page, 2)
    return (await readSave(page)).state.storage.inventoryDurability[0]?.current ?? 0
  }
  const plain = await usesAfterKill()
  const mended = await usesAfterKill({ mending: 1 })
  // A skeleton gives five points of experience, and each mends two uses.
  expect(mended - plain, `${String(mended)} uses with mending, ${String(plain)} without`).toBe(10)
})

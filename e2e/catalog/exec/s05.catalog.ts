import { expect, type Page } from '@playwright/test'
import { EntityHealthPoints, blockIdOf, type BlockType, type ItemType } from '@nerima-games/mc-kernel'
import { STATUS_EFFECT_NAMES, type StatusEffectName } from '@nerima-games/mc-kernel/domain/status-effect'
import { HungerPoints } from '@nerima-games/mc-sim'
import { StatusEffectStateSchema } from '@nerima-games/mx-gameplay'
import { Option, Schema } from 'effect'

import { autopilotObservation, countOf } from '../../drivers/exec/observation.ts'
import { ensurePointerLock, feet, horizontalDistance, lookAtPoint } from '../../drivers/navigate.ts'
import { callQa } from '../../helpers/qa'
import { test } from '../cases/measured.ts'
import { openSave, type CatalogScene } from './sky-scene'

type Effect = { readonly type: StatusEffectName; readonly amplifier: number; readonly absorption?: number; readonly seconds?: number }
type Block = readonly [number, number, number, BlockType]
type World = {
  readonly items?: ReadonlyArray<ItemType>
  readonly blocks?: ReadonlyArray<Block>
  readonly height?: number
  /** Where on both horizontal axes the player starts. */
  readonly from?: number
  readonly vitals?: { readonly health?: number; readonly hunger?: number }
}

const id = (block: BlockType): number => Option.getOrThrow(blockIdOf(block))

/** A stone floor over the whole chunk, with the player at its middle. */
const open = async (page: Page, effect: Effect | undefined, world: World = {}): Promise<void> => {
  const floor = Array.from({ length: 256 }, (_, index) => [index % 16, 199, Math.floor(index / 16), id('stone')] as const)
  const scene: CatalogScene = {
    blocks: [...floor, ...(world.blocks ?? []).map(([x, y, z, block]) => [x, y, z, id(block)] as const)],
    feetPosition: { x: world.from ?? 8.5, y: 200 + (world.height ?? 0), z: world.from ?? 8.5 },
    ticks: 6000,
    vitals: {
      healthPoints: EntityHealthPoints(world.vitals?.health ?? 20),
      hungerPoints: HungerPoints(world.vitals?.hunger ?? 20),
    },
    statusEffects: Schema.decodeUnknownSync(StatusEffectStateSchema)(effect === undefined
      ? { effects: [] }
      : {
          effects: [{ type: effect.type, amplifier: effect.amplifier, remainingSecs: effect.seconds ?? 600, pulseClockSecs: 0 }],
          ...(effect.absorption === undefined ? {} : { absorptionHealthPoints: effect.absorption }),
        }),
  }
  await openSave(page, (world.items ?? []).map((item) => ({ item, count: 1 })), scene)
}

const vitals = async (page: Page): Promise<{ readonly healthPoints: number; readonly hungerPoints: number }> =>
  (await callQa<{ vitals: { healthPoints: number; hungerPoints: number } }>(page, 'gameplay.snapshot')).vitals

/** Game seconds by the host's own 20 Hz tick. One slow frame runs up to half a second of them. */
const gameSeconds = async (page: Page): Promise<number> => (await autopilotObservation(page)).tick / 20

const playFor = async (page: Page, seconds: number): Promise<void> => {
  const until = await gameSeconds(page) + seconds
  await expect.poll(() => gameSeconds(page), { intervals: [50], timeout: 600_000 }).toBeGreaterThanOrEqual(until)
}

/** Blocks walked a game second, taken between two observations of a player already moving. */
const walkingSpeed = async (page: Page, effect: Effect | undefined): Promise<number> => {
  // The floor's far corner, so that the diagonal ahead is the longest there is.
  await open(page, effect, { from: 14.5 })
  await ensurePointerLock(page)
  const at = async () => {
    const { tick, pose } = await autopilotObservation(page)
    return { seconds: tick / 20, position: pose.feetPosition }
  }
  const still = await at()
  await page.keyboard.down('KeyW')
  let first = still
  await expect.poll(async () => {
    first = await at()
    return horizontalDistance(still.position, first.position)
  }, { intervals: [50], timeout: 60_000 }).toBeGreaterThan(0)
  await playFor(page, 0.8)
  const last = await at()
  await page.keyboard.up('KeyW')
  return horizontalDistance(first.position, last.position) / (last.seconds - first.seconds)
}

const jumpHeight = async (page: Page, effect: Effect | undefined): Promise<number> => {
  await open(page, effect)
  await ensurePointerLock(page)
  await playFor(page, 0.5)
  const ground = (await feet(page)).y
  let highest = ground
  await page.keyboard.down('Space')
  for (const until = await gameSeconds(page) + 6; await gameSeconds(page) < until;) highest = Math.max(highest, (await feet(page)).y)
  await page.keyboard.up('Space')
  return highest - ground
}

/** Health once a fall from 15 blocks has ended. */
const healthAfterFall = async (page: Page, effect: Effect | undefined): Promise<number> => {
  await open(page, effect, { height: 15 })
  await expect.poll(async () => (await feet(page)).y, { timeout: 60_000 }).toBeLessThan(200.1)
  await playFor(page, 1)
  return (await vitals(page)).healthPoints
}

const healthAfter = async (page: Page, effect: Effect | undefined, block: 'water' | 'lava', seconds: number): Promise<number> => {
  // Tall enough that buoyancy (1.8 blocks a second) cannot lift the eyes out; a lid does not stop a swimmer.
  const column = Array.from({ length: 50 }, (_, index) => [8, 200 + index, 8, block] as const)
  await open(page, effect, { blocks: column })
  await playFor(page, seconds)
  return (await vitals(page)).healthPoints
}

const secondsToMine = async (page: Page, effect: Effect | undefined): Promise<number> => {
  await open(page, effect, { blocks: [[8, 201, 6, 'crafting_table']] })
  await ensurePointerLock(page)
  await lookAtPoint(page, { x: 8.5, y: 201.5, z: 6.5 })
  const from = await gameSeconds(page)
  await page.mouse.down()
  await expect.poll(async () => countOf(await autopilotObservation(page), 'crafting_table'), {
    intervals: [50],
    timeout: 120_000,
  }).toBe(1)
  await page.mouse.up()
  return await gameSeconds(page) - from
}

const losesHealth = (type: StatusEffectName) => async (page: Page): Promise<void> => {
  await open(page, { type, amplifier: 2 })
  await expect.poll(async () => (await vitals(page)).healthPoints, { timeout: 30_000 }).toBeLessThan(20)
}

const survivesFall = (effect: Effect) => async (page: Page): Promise<void> => {
  expect(await healthAfterFall(page, undefined)).toBeLessThan(20)
  expect(await healthAfterFall(page, effect)).toBe(20)
}

const survivesIn = (type: StatusEffectName, block: 'water' | 'lava', seconds: number) => async (page: Page): Promise<void> => {
  expect(await healthAfter(page, undefined, block, seconds)).toBeLessThan(20)
  expect(await healthAfter(page, { type, amplifier: 0 }, block, seconds)).toBe(20)
}

/** What each effect changes that the page can be asked about. */
const JUDGES: Partial<Record<StatusEffectName, (page: Page) => Promise<void>>> = {
  speed: async (page) => {
    const plain = await walkingSpeed(page, undefined)
    expect(await walkingSpeed(page, { type: 'speed', amplifier: 2 })).toBeGreaterThan(plain * 1.3)
  },
  slowness: async (page) => {
    const plain = await walkingSpeed(page, undefined)
    expect(await walkingSpeed(page, { type: 'slowness', amplifier: 3 })).toBeLessThan(plain * 0.7)
  },
  jump_boost: async (page) => {
    const plain = await jumpHeight(page, undefined)
    expect(plain).toBeGreaterThan(0.5)
    expect(await jumpHeight(page, { type: 'jump_boost', amplifier: 4 })).toBeGreaterThan(plain + 0.5)
  },
  haste: async (page) => {
    const plain = await secondsToMine(page, undefined)
    expect(await secondsToMine(page, { type: 'haste', amplifier: 9 })).toBeLessThan(plain * 0.75)
  },
  mining_fatigue: async (page) => {
    const plain = await secondsToMine(page, undefined)
    expect(await secondsToMine(page, { type: 'mining_fatigue', amplifier: 0 })).toBeGreaterThan(plain * 1.5)
  },
  poison: losesHealth('poison'),
  wither: losesHealth('wither'),
  regeneration: async (page) => {
    // Hunger below 18 stops natural regeneration.
    await open(page, { type: 'regeneration', amplifier: 2 }, { vitals: { health: 10, hunger: 10 } })
    await expect.poll(async () => (await vitals(page)).healthPoints, { timeout: 30_000 }).toBeGreaterThan(10)
  },
  hunger: async (page) => {
    await open(page, { type: 'hunger', amplifier: 100 })
    await expect.poll(async () => (await vitals(page)).hungerPoints, { timeout: 30_000 }).toBeLessThan(20)
  },
  levitation: async (page) => {
    await open(page, { type: 'levitation', amplifier: 0 })
    await expect.poll(async () => (await feet(page)).y, { timeout: 30_000 }).toBeGreaterThan(201)
  },
  slow_falling: survivesFall({ type: 'slow_falling', amplifier: 0 }),
  resistance: survivesFall({ type: 'resistance', amplifier: 4 }),
  absorption: survivesFall({ type: 'absorption', amplifier: 4, absorption: 20 }),
  fire_resistance: survivesIn('fire_resistance', 'lava', 3),
  water_breathing: survivesIn('water_breathing', 'water', 20),
}

for (const type of STATUS_EFFECT_NAMES) {
  test(`t2/G-08 ${type} changes what it should`, { tag: '@catalog:t2/G-08' }, async ({ page }) => {
    const judge = JUDGES[type]
    test.skip(judge === undefined, 'not checked: no consequence of this effect is judged')
    await judge!(page)
  })
}

const AMPLIFIERS = [0, 1]
/** One that runs out while the test watches, and one that does not. */
const DURATIONS = [8, 600]

/** Seconds left on the HUD line for `type`, or undefined when it is not shown. */
const shownSecs = async (page: Page, type: string): Promise<number | undefined> => {
  const entry = (await page.locator('body').getAttribute('data-status-effects'))
    ?.split(',')
    .find((part) => part.startsWith(`${type}:`))
  return entry === undefined ? undefined : Number(entry.slice(type.length + 1))
}

type Effects = {
  readonly statusEffects: { readonly effects: ReadonlyArray<{ readonly type: string; readonly amplifier: number }> }
}

test('t3/X-07 effects at each strength', { tag: '@catalog:t3/X-07' }, () => {
  test.skip(true, 'not checked: what each strength changes')
})

for (const type of STATUS_EFFECT_NAMES) {
  test(`t3/X-07 ${type} is shown, counts down and runs out at both strengths and lengths`, { tag: '@catalog:t3/X-07' }, async ({ page }) => {
    for (const amplifier of AMPLIFIERS) {
      for (const seconds of DURATIONS) {
        const label = `amplifier ${String(amplifier)}, ${String(seconds)}s`
        await open(page, { type, amplifier, seconds })
        await expect.poll(() => shownSecs(page, type), { message: `${label} is on the HUD` }).toBeLessThanOrEqual(seconds)
        await expect(page.locator('#status-effects-hud'), label).toContainText(`${type}: `)
        const { statusEffects } = await callQa<Effects>(page, 'gameplay.snapshot')
        expect(statusEffects.effects.find((effect) => effect.type === type)?.amplifier, label).toBe(amplifier)
        const first = (await shownSecs(page, type))!
        if (seconds === DURATIONS[0]) {
          await expect.poll(() => shownSecs(page, type), { message: `${label} runs out`, timeout: 60_000 }).toBeUndefined()
          await expect(page.locator('#status-effects-hud'), label).toBeHidden()
        } else {
          await expect.poll(() => shownSecs(page, type), { message: `${label} counts down` }).toBeLessThan(first)
        }
      }
    }
  })
}

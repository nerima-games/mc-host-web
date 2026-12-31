import { expect, type Page } from '@playwright/test'
import type { BlockStateValues, BlockType } from '@nerima-games/mc-kernel'

import type { SessionState } from '../../../../apps/web/session-persistence'
import { savedWorld, type SlotSpec } from '../../../../test/fixtures/catalog-save'
import { lookAt } from '../../../drivers/input'
import { ensurePointerLock } from '../../../drivers/navigate'
import { observe } from '../../../drivers/observe'
import { readFixture } from '../../../helpers/open-fixture'
import { waitForSimulationProgress } from '../../../helpers/simulation-wait'
import { test } from '../../cases/measured'
import { readSave } from '../read-save'
import { openScene } from '../save-fixture'
import { waitForWorld } from '../sky-scene'

// The title of D-01 gives the speeds; 0.01 b/s is the tolerance cat-t1-design fixes.
const WALK = 4.317
const SPRINT = 5.612
const SNEAK = 1.295
const SPEED_TOLERANCE = 0.01

/** Half the player's width and its height: a body touching a face stops this far from it. */
const HALF_WIDTH = 0.3
const HEIGHT = 1.8
/** Collision leaves the body this close to the face it touches. */
const CONTACT = 0.01

/** The top of the stage floor: high enough that only sky is around it. */
const GROUND = 200

type Vec = { readonly x: number; readonly y: number; readonly z: number }
type Placed = readonly [x: number, y: number, z: number, block: BlockType, state?: BlockStateValues]
type Snapshot = {
  readonly pose: { readonly feetPosition: Vec }
  readonly environmentalContact: { readonly simulationElapsedSecs: number }
  readonly fall: { readonly grounded: boolean }
  readonly vitals: { readonly healthPoints: number; readonly lastDamageCause?: string }
  readonly dead: boolean
  readonly inventory: { readonly slots: ReadonlyArray<{ readonly item: string; readonly count: number } | null> }
}
type Sample = Vec & { readonly secs: number; readonly grounded: boolean; readonly health: number }

// The scenes start facing -z, so no test has to turn first, and a small picture keeps the
// software renderer of CI close to one tick a frame.
test.use({ viewport: { width: 640, height: 360 } })

const box = (
  [x0, x1]: readonly [number, number],
  [y0, y1]: readonly [number, number],
  [z0, z1]: readonly [number, number],
  block: BlockType,
  state?: BlockStateValues,
): Placed[] => {
  const cells: Placed[] = []
  for (let x = x0; x <= x1; x += 1) {
    for (let y = y0; y <= y1; y += 1) {
      for (let z = z0; z <= z1; z += 1) cells.push(state === undefined ? [x, y, z, block] : [x, y, z, block, state])
    }
  }
  return cells
}

/** 48 blocks toward -z and 13 wide. */
const RUNWAY = box([2, 14], [GROUND - 1, GROUND - 1], [-32, 15], 'stone')
const START: Vec = { x: 8.5, y: GROUND, z: 14.5 }

type Stage = {
  readonly blocks: ReadonlyArray<Placed>
  readonly from?: Vec
  readonly yaw?: number
  readonly slots?: ReadonlyArray<SlotSpec>
  readonly state?: Partial<SessionState>
}

const snapshot = (page: Page): Promise<Snapshot> => observe<Snapshot>(page, 'gameplay.snapshot')

const open = async (page: Page, stage: Stage): Promise<void> => {
  const base = readFixture('F01')
  const { state } = savedWorld(base.records, base.sessionId)
  await openScene(page, 'F01', {
    slots: stage.slots ?? [],
    blocks: stage.blocks.map(([x, y, z, block, values]) => ({
      dimension: 'overworld', at: { x, y, z }, block, ...(values === undefined ? {} : { state: values }),
    })),
    state: {
      player: { feetPosition: stage.from ?? START, yawRadians: stage.yaw ?? 0, pitchRadians: 0 },
      time: { ...state.time, ticks: 6000 },
      ...stage.state,
    },
  })
  // A frame that fails stops the game under its loading screen, which would otherwise be waited out.
  await page.waitForFunction(() =>
    ['failed', 'stopped'].includes(document.body.getAttribute('data-mc-compose-boot') ?? '')
    || [...document.querySelectorAll('[data-mx-ui="loading"]')].every((cover) => !cover.checkVisibility()))
  await expect(page.locator('body'), 'the game keeps running').not.toHaveAttribute('data-mc-compose-boot', /failed|stopped/u)
  await waitForWorld(page)
}

const openGrounded = async (page: Page, stage: Stage): Promise<void> => {
  await open(page, stage)
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-player-grounded', 'true')
  await ensurePointerLock(page)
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

/** The body after every rendered frame for `secs` simulated seconds. Only reads the game. */
const record = (page: Page, secs: number): Promise<ReadonlyArray<Sample>> =>
  page.evaluate(async (span) => {
    const transport = window.__NERIMA_GAMES_QA__
    if (transport === undefined) throw new Error('missing QA transport')
    const samples: Sample[] = []
    for (;;) {
      const result = await transport.dispatch('gameplay', 'snapshot', null)
      if (result._tag === 'Failure') throw new Error(JSON.stringify(result.error))
      const { pose, environmentalContact, fall, vitals } = result.value as Snapshot
      const secsNow = environmentalContact.simulationElapsedSecs
      if (samples.at(-1)?.secs !== secsNow) {
        samples.push({ ...pose.feetPosition, secs: secsNow, grounded: fall.grounded, health: vitals.healthPoints })
      }
      if (secsNow >= samples[0]!.secs + span) return samples
      await new Promise<void>((resolve) => { requestAnimationFrame(() => { resolve() }) })
    }
  }, secs)

const down = async (page: Page, ...keys: string[]): Promise<void> => {
  for (const key of keys) await page.keyboard.down(key)
}
const up = async (page: Page, ...keys: string[]): Promise<void> => {
  for (const key of keys) await page.keyboard.up(key)
}

const speedBetween = (from: Sample, to: Sample): number => Math.hypot(to.x - from.x, to.z - from.z) / (to.secs - from.secs)

/** The speeds between neighbouring frames. */
const speedsOf = (samples: ReadonlyArray<Sample>): ReadonlyArray<number> =>
  samples.slice(1).map((sample, index) => speedBetween(samples[index]!, sample))

/** Ground friction leaves under 0.3% of the gap to the steady speed after this long. */
const RAMP_SECS = 0.5

const steadySpeed = async (page: Page, ...keys: string[]): Promise<number> => {
  await down(page, ...keys)
  await advance(page, RAMP_SECS)
  const samples = await record(page, 1)
  await up(page, ...keys)
  return speedBetween(samples[0]!, samples.at(-1)!)
}

const expectSpeed = (actual: number, expected: number, what: string): void => {
  expect.soft(Math.abs(actual - expected), `${what}: ${actual.toFixed(3)} b/s, expected ${expected.toFixed(3)}`)
    .toBeLessThanOrEqual(SPEED_TOLERANCE)
}

test('D-01 walking, sprinting and sneaking speeds', { tag: ['@catalog:t1/D-01'] }, async ({ page }) => {
  for (const [what, keys, expected] of [
    ['walking', ['KeyW'], WALK],
    ['sprinting', ['ControlLeft', 'KeyW'], SPRINT],
    ['sneaking', ['ShiftLeft', 'KeyW'], SNEAK],
  ] as const) {
    await openGrounded(page, { blocks: RUNWAY })
    expectSpeed(await steadySpeed(page, ...keys), expected, what)
  }
})

/** One jump with `keys` already held at a steady speed. */
const jump = async (page: Page, ...keys: string[]): Promise<{ readonly height: number; readonly distance: number }> => {
  await openGrounded(page, { blocks: RUNWAY })
  if (keys.length > 0) {
    await down(page, ...keys)
    await advance(page, RAMP_SECS)
  }
  const recording = record(page, 2.5)
  await down(page, 'Space')
  await until(page, (value) => !value.fall.grounded, 'the jump leaves the ground')
  await up(page, 'Space')
  const samples = await recording
  await up(page, ...keys)
  const first = samples.findIndex((sample) => !sample.grounded)
  const landing = samples.findIndex((sample, index) => index > first && sample.grounded)
  expect(first, 'the jump starts from the ground').toBeGreaterThan(0)
  expect(landing, 'the jump lands').toBeGreaterThan(first)
  const flight = samples.slice(first - 1, landing + 1)
  return {
    height: Math.max(...flight.map((sample) => sample.y)) - GROUND,
    distance: Math.hypot(flight.at(-1)!.x - flight[0]!.x, flight.at(-1)!.z - flight[0]!.z),
  }
}

test('D-02 jump height and sprint jump distance', { tag: ['@catalog:t1/D-02'] }, async ({ page }) => {
  // A jump must clear one block, and the title's 1.25 is under one and a half.
  const standing = await jump(page)
  expect(standing.height, `a standing jump rises ${standing.height.toFixed(3)}`).toBeGreaterThan(1)
  expect(standing.height, `a standing jump rises ${standing.height.toFixed(3)}`).toBeLessThan(1.5)
  expect(standing.distance, 'a standing jump goes nowhere').toBeLessThan(0.05)

  const walking = await jump(page, 'KeyW')
  const sprinting = await jump(page, 'ControlLeft', 'KeyW')
  expect(sprinting.height).toBeGreaterThan(1)
  expect(sprinting.distance, `a sprint jump goes ${sprinting.distance.toFixed(2)}, a walking jump ${walking.distance.toFixed(2)}`)
    .toBeGreaterThan(walking.distance)
})

/** A wall across the runway whose near face is at z = 11. */
const across = (top: number, block: BlockType = 'stone'): Placed[] => box([2, 14], [GROUND, top], [4, 10], block)
const FACE_Z = 11

test('D-03 one block is climbed by jumping, two are not, and a slab is stepped over', { tag: ['@catalog:t1/D-03', '@catalog:t3/X-12'] }, async ({ page }) => {
  await openGrounded(page, { blocks: [...RUNWAY, ...across(GROUND)] })
  await down(page, 'KeyW')
  const blocked = (await advance(page, 2)).pose.feetPosition
  expect(blocked.y, 'walking does not climb a block').toBeCloseTo(GROUND, 2)
  expect(blocked.z, 'the block stops a walk').toBeCloseTo(FACE_Z + HALF_WIDTH, 1)
  await down(page, 'Space')
  await advance(page, 1.5)
  await up(page, 'Space', 'KeyW')
  const climbed = await until(page, (value) => value.fall.grounded, 'landing on the block')
  expect(climbed.pose.feetPosition.y, 'a jump climbs one block').toBeCloseTo(GROUND + 1, 2)

  await openGrounded(page, { blocks: [...RUNWAY, ...across(GROUND + 1)] })
  await down(page, 'KeyW', 'Space')
  const samples = await record(page, 5)
  await up(page, 'KeyW', 'Space')
  expect(Math.max(...samples.map((sample) => sample.y)), 'it was jumping').toBeGreaterThan(GROUND + 0.5)
  expect(Math.min(...samples.map((sample) => sample.z)), 'two blocks stop a jump').toBeGreaterThanOrEqual(FACE_Z + HALF_WIDTH - CONTACT)

  await openGrounded(page, { blocks: [...RUNWAY, ...across(GROUND, 'stone_slab')] })
  await down(page, 'KeyW')
  const stepped = (await advance(page, 2)).pose.feetPosition
  await up(page, 'KeyW')
  expect(stepped.y, 'walking steps onto a slab').toBeCloseTo(GROUND + 0.5, 2)
  expect(stepped.z).toBeLessThan(FACE_Z)
})

test('D-04 a wall stops the body and lets it slide past its corner', { tag: ['@catalog:t1/D-04'] }, async ({ page }) => {
  // The wall's near face is x = 10 and it ends at z = 4; the walk is diagonal, into the wall.
  await openGrounded(page, {
    blocks: [...RUNWAY, ...box([10, 10], [GROUND, GROUND + 1], [4, 15], 'stone')],
    yaw: -Math.PI / 4,
  })
  await down(page, 'KeyW')
  const samples = await record(page, 5)
  await up(page, 'KeyW')
  const beside = samples.filter((sample) => sample.z > 4 + HALF_WIDTH + CONTACT)
  expect(Math.max(...beside.map((sample) => sample.x)), 'the body never enters the wall').toBeLessThanOrEqual(10 - HALF_WIDTH + CONTACT)
  const sliding = beside.filter((sample) => sample.x > 10 - HALF_WIDTH - CONTACT)
  expect(sliding.length, 'the body slides along the wall').toBeGreaterThan(2)
  // The part of a diagonal walk along the wall; a seam between two blocks that caught the body would lower it.
  expect(speedBetween(sliding[0]!, sliding.at(-1)!), 'nothing catches the body').toBeGreaterThan(WALK * Math.SQRT1_2 * 0.95)
  expect(samples.at(-1)!.x, 'the body rounds the corner').toBeGreaterThan(10 + HALF_WIDTH)
})

test('D-04 an inner corner holds the body and lets it leave', { tag: ['@catalog:t1/D-04'] }, async ({ page }) => {
  await openGrounded(page, {
    blocks: [...RUNWAY, ...box([10, 10], [GROUND, GROUND + 1], [8, 15], 'stone'), ...box([2, 14], [GROUND, GROUND + 1], [8, 8], 'stone')],
    yaw: -Math.PI / 4,
  })
  await down(page, 'KeyW')
  const samples = await record(page, 4)
  await up(page, 'KeyW')
  const held = samples.at(-1)!
  expect(held.x).toBeCloseTo(10 - HALF_WIDTH, 1)
  expect(held.z).toBeCloseTo(9 + HALF_WIDTH, 1)
  expect(Math.max(...samples.map((sample) => sample.x))).toBeLessThanOrEqual(10 - HALF_WIDTH + CONTACT)
  expect(Math.min(...samples.map((sample) => sample.z))).toBeGreaterThanOrEqual(9 + HALF_WIDTH - CONTACT)
  await down(page, 'KeyS')
  const left = (await advance(page, 1)).pose.feetPosition
  await up(page, 'KeyS')
  expect(Math.hypot(left.x - held.x, left.z - held.z), 'the corner lets go').toBeGreaterThan(2)
})

test('D-04 a ceiling stops a jump, and a passage one block wide is walked through', { tag: ['@catalog:t1/D-04', '@catalog:t3/X-12'] }, async ({ page }) => {
  const passage = [
    ...box([7, 7], [GROUND, GROUND + 1], [2, 9], 'stone'),
    ...box([9, 9], [GROUND, GROUND + 1], [2, 9], 'stone'),
    ...box([7, 9], [GROUND + 2, GROUND + 2], [2, 9], 'stone'),
  ]
  await openGrounded(page, { blocks: [...RUNWAY, ...passage] })
  await down(page, 'KeyW')
  const samples = await record(page, 4)
  await up(page, 'KeyW')
  expect(samples.at(-1)!.z, 'the passage is walked through').toBeLessThan(2 - HALF_WIDTH)
  const inside = samples.filter((sample) => sample.z < 10 && sample.z > 2)
  expect(inside.length).toBeGreaterThan(2)
  expect(speedBetween(inside[0]!, inside.at(-1)!), 'nothing catches the body').toBeGreaterThan(WALK * 0.95)

  await openGrounded(page, { blocks: [...RUNWAY, ...passage], from: { x: 8.5, y: GROUND, z: 5.5 } })
  await down(page, 'Space')
  const jumping = await record(page, 3)
  await up(page, 'Space')
  const highest = Math.max(...jumping.map((sample) => sample.y))
  expect(highest, 'it jumped').toBeGreaterThan(GROUND)
  expect(highest + HEIGHT, 'the head stays under the ceiling').toBeLessThanOrEqual(GROUND + 2 + CONTACT)
  const landed = await until(page, (value) => value.fall.grounded, 'landing under the ceiling')
  expect(landed.pose.feetPosition.y).toBeCloseTo(GROUND, 2)
})

test('D-05 the body gathers speed and slows down', { tag: ['@catalog:t1/D-05'] }, async ({ page }) => {
  await openGrounded(page, { blocks: RUNWAY })
  const starting = record(page, 1.5)
  await down(page, 'KeyW')
  const gathering = speedsOf(await starting)
  const moving = gathering.slice(gathering.findIndex((speed) => speed > 0))
  expect(moving[0]!, 'the first step is not at full speed').toBeLessThan(WALK * 0.95)
  expect(moving.at(-1)!, 'full speed is reached').toBeGreaterThan(WALK * 0.99)
  moving.slice(1).forEach((speed, index) => {
    expect(speed, `the speed never drops while gathering: ${moving.map((value) => value.toFixed(2)).join(' ')}`)
      .toBeGreaterThanOrEqual(moving[index]! - SPEED_TOLERANCE)
  })

  const stopping = record(page, 1.5)
  await up(page, 'KeyW')
  const slowing = speedsOf(await stopping)
  slowing.slice(1).forEach((speed, index) => {
    expect(speed, `the speed never rises while slowing: ${slowing.map((value) => value.toFixed(2)).join(' ')}`)
      .toBeLessThanOrEqual(slowing[index]! + SPEED_TOLERANCE)
  })
  expect(slowing.some((speed) => speed > WALK * 0.02 && speed < WALK * 0.95), 'the body does not stop dead').toBe(true)
  expect(slowing.at(-1)!, 'the body comes to rest').toBeLessThan(SPEED_TOLERANCE)
})

test('D-05 the keys steer the body in the air, more weakly than on the ground', { tag: ['@catalog:t1/D-05'] }, async ({ page }) => {
  /** Speed toward -z a fifth of a second after W is let go, and at the end; S goes down in its place when `turning`. */
  const afterTurning = async (airborne: boolean, turning = true): Promise<{ readonly early: number; readonly last: number }> => {
    await openGrounded(page, { blocks: RUNWAY })
    await down(page, 'KeyW')
    await advance(page, RAMP_SECS)
    if (airborne) {
      await down(page, 'Space')
      await until(page, (value) => !value.fall.grounded, 'the jump leaves the ground')
      await up(page, 'Space')
    }
    const recording = record(page, 1)
    await up(page, 'KeyW')
    if (turning) await down(page, 'KeyS')
    const samples = await recording
    if (turning) await up(page, 'KeyS')
    const steps = samples.slice(1).map((sample, index) => ({
      speed: (samples[index]!.z - sample.z) / (sample.secs - samples[index]!.secs),
      secs: sample.secs,
      grounded: sample.grounded || samples[index]!.grounded,
    })).filter((step) => !airborne || !step.grounded)
    const turned = steps.findIndex((step) => step.speed < WALK * 0.93)
    expect(turned, 'the swap of keys shows').toBeGreaterThanOrEqual(0)
    const at = steps[turned]!.secs
    const early = steps.slice(turned).filter((step) => step.secs <= at + 0.2)
    return { early: early.at(-1)!.speed, last: steps.at(-1)!.speed }
  }
  const ground = await afterTurning(false)
  const air = await afterTurning(true)
  const drifting = await afterTurning(true, false)
  expect(ground.early, 'on the ground the body has already turned back').toBeLessThan(0)
  expect(air.early, 'in the air it still flies on').toBeGreaterThan(0)
  expect(air.last, 'the air slows it and turns it before it lands').toBeLessThan(WALK * 0.5)
  // The drag of the air slows a body with no key down too. S takes at least one more block a second off in a jump.
  expect(air.last, `S in the air: ${air.last.toFixed(2)} b/s before the landing, no key: ${drifting.last.toFixed(2)} b/s`).toBeLessThan(drifting.last - 1)
})

test('D-07 lava slows a walk', { tag: ['@catalog:t1/D-07'] }, async ({ page }) => {
  const channel = [
    ...box([6, 6], [GROUND, GROUND + 1], [-8, 15], 'stone'),
    ...box([10, 10], [GROUND, GROUND + 1], [-8, 15], 'stone'),
    ...box([6, 10], [GROUND, GROUND + 1], [-9, -9], 'stone'),
    ...box([6, 10], [GROUND, GROUND + 1], [15, 15], 'stone'),
    ...box([6, 10], [GROUND - 2, GROUND - 2], [-9, 9], 'stone'),
  ]
  // Lava kills in two and a half seconds, so the player walks into it and the speed is read right after.
  const speedIn = async (fill: BlockType): Promise<number> => {
    const trench = box([7, 9], [GROUND - 1, GROUND - 1], [-8, 8], fill)
    await openGrounded(page, { blocks: [...RUNWAY, ...channel, ...trench], from: { x: 8.5, y: GROUND, z: 13.5 } })
    const recording = record(page, 4)
    await down(page, 'KeyW')
    const samples = await recording
    await up(page, 'KeyW')
    const entered = samples.findIndex(({ z }) => z < 8)
    expect(entered, 'the player walks into the trench').toBeGreaterThan(0)
    const start = samples.findIndex(({ secs }) => secs >= samples[entered]!.secs + 0.5)
    const end = samples.findIndex(({ secs }) => secs >= samples[entered]!.secs + 1.5)
    return speedBetween(samples[start]!, samples[end]!)
  }
  const dry = await speedIn('air')
  const lava = await speedIn('lava')
  expectSpeed(dry, WALK, 'the same trench without lava')
  expect(lava, 'the body still moves').toBeGreaterThan(0.1)
  expect(lava, `lava slows it: ${lava.toFixed(3)} b/s against ${dry.toFixed(3)}`).toBeLessThan(dry * 0.9)
})

const LADDER_ON_WALL = [
  ...box([2, 14], [GROUND, GROUND + 4], [4, 9], 'stone'),
  ...box([8, 8], [GROUND, GROUND + 4], [10, 10], 'ladder', { facing: 'south', waterlogged: false }),
]

test('D-08 a ladder is climbed and holds a descent', { tag: ['@catalog:t1/D-08'] }, async ({ page }) => {
  await openGrounded(page, { blocks: [...RUNWAY, ...LADDER_ON_WALL] })
  // The key goes up as soon as the body is over the blocks: a longer walk would cross them and fall off.
  const limit = (await snapshot(page)).environmentalContact.simulationElapsedSecs + 10
  let highest = GROUND
  await down(page, 'KeyW')
  const top = await until(
    page,
    ({ pose, environmentalContact }) => {
      highest = Math.max(highest, pose.feetPosition.y)
      return (pose.feetPosition.y >= GROUND + 5 && pose.feetPosition.z < 9.8) || environmentalContact.simulationElapsedSecs >= limit
    },
    'standing above the ladder',
  )
  await up(page, 'KeyW')
  expect(top.pose.feetPosition.z, `the ladder leads onto the blocks; the feet reached ${(highest - GROUND).toFixed(2)} of 5 blocks and ended at ${(top.pose.feetPosition.y - GROUND).toFixed(2)}`).toBeLessThan(9.8)
  expect((await advance(page, 1)).pose.feetPosition.y, 'the body stands on the top').toBeCloseTo(GROUND + 5, 1)

  await open(page, { blocks: [...RUNWAY, ...LADDER_ON_WALL], from: { x: 8.5, y: GROUND + 4.9, z: 10.55 } })
  const landed = await until(page, (value) => value.fall.grounded && value.pose.feetPosition.y < GROUND + 0.1, 'reaching the ladder foot')
  // A fall from here would take ceil(4.9 - 3) = 2 points.
  expect(landed.vitals.healthPoints, 'a ladder breaks the fall').toBe(20)
})

test('D-08 a ladder is climbed by holding jump, without a movement key', { tag: ['@catalog:t1/D-08'] }, async ({ page }) => {
  await open(page, { blocks: [...RUNWAY, ...LADDER_ON_WALL], from: { x: 8.5, y: GROUND, z: 10.55 } })
  await until(page, (value) => value.fall.grounded, 'standing at the ladder foot')
  const limit = (await snapshot(page)).environmentalContact.simulationElapsedSecs + 10
  await down(page, 'Space')
  const reached = await until(
    page,
    ({ pose, environmentalContact }) => pose.feetPosition.y >= GROUND + 4 || environmentalContact.simulationElapsedSecs >= limit,
    'climbing the ladder',
  )
  await up(page, 'Space')
  expect(reached.pose.feetPosition.y, 'a jump alone rises about 1.25 blocks').toBeGreaterThanOrEqual(GROUND + 4)
})

test('D-08 soul sand slows, ice slides, and walking beside them changes nothing', { tag: ['@catalog:t1/D-08'] }, async ({ page }) => {
  const on = async (block: BlockType): Promise<{ readonly speed: number; readonly glide: number }> => {
    await openGrounded(page, { blocks: box([2, 14], [GROUND - 1, GROUND - 1], [-32, 15], block) })
    const speed = await steadySpeed(page, 'KeyW')
    const released = (await snapshot(page)).pose.feetPosition
    const rest = (await advance(page, 1.5)).pose.feetPosition
    return { speed, glide: Math.hypot(rest.x - released.x, rest.z - released.z) }
  }
  const stone = await on('stone')
  const soulSand = await on('soul_sand')
  const ice = await on('ice')
  expect(soulSand.speed, 'soul sand is walked on').toBeGreaterThan(0.5)
  expect(soulSand.speed, `soul sand ${soulSand.speed.toFixed(3)} b/s, stone ${stone.speed.toFixed(3)}`).toBeLessThan(stone.speed * 0.9)
  expect(ice.speed, 'ice is walked on').toBeGreaterThan(0.5)
  expect(ice.glide, `ice glides ${ice.glide.toFixed(3)}, stone ${stone.glide.toFixed(3)}`).toBeGreaterThan(stone.glide * 2)

  await openGrounded(page, {
    blocks: [...RUNWAY, ...box([7, 7], [GROUND, GROUND + 1], [-32, 15], 'soul_sand'), ...box([9, 9], [GROUND, GROUND + 1], [-32, 15], 'ice')],
  })
  expectSpeed(await steadySpeed(page, 'KeyW'), WALK, 'between soul sand and ice')
})

test('D-10 the void kills a body that falls out of the world', { tag: ['@catalog:t1/D-10'] }, async ({ page }) => {
  // A lined shaft through the bottom layer: nothing generated around it can flow in.
  await open(page, {
    blocks: [...box([6, 10], [0, 20], [6, 10], 'stone'), ...box([7, 9], [0, 20], [7, 9], 'air')],
    from: { x: 8.5, y: 15, z: 8.5 },
  })
  const deadline = (await snapshot(page)).environmentalContact.simulationElapsedSecs + 60
  const last = await until(page, (value) => value.dead || value.environmentalContact.simulationElapsedSecs >= deadline, 'a minute of falling')
  expect(last.dead, `alive at y ${last.pose.feetPosition.y.toFixed(1)} with ${String(last.vitals.healthPoints)} health`).toBe(true)
  expect(last.vitals.lastDamageCause).toBe('void')
})

test('D-10 nothing is placed above the height limit, which is y 255 in this product', { tag: ['@catalog:t1/D-10'] }, async ({ page }) => {
  // The world of this product is 256 blocks high from y 0. Java Edition builds up to y 319 since 1.18.
  const top = 255
  await openGrounded(page, {
    blocks: box([2, 14], [top - 1, top - 1], [0, 15], 'stone'),
    from: { x: 8.5, y: top, z: 8.5 },
    slots: [{ item: 'cobblestone', count: 4 }],
  })
  const held = async (): Promise<number> => (await snapshot(page)).inventory.slots[0]?.count ?? 0
  const placeAt = async (pitch: number): Promise<number> => {
    await lookAt(page, 0, pitch)
    await page.mouse.down({ button: 'right' })
    await page.mouse.up({ button: 'right' })
    await advance(page, 0.5)
    return held()
  }
  // Onto the floor two blocks ahead: the last layer of the world takes a block.
  expect(await placeAt(-Math.atan2(1.62, 2)), 'the top layer takes a block').toBe(3)
  // Onto the top face of that block, which would be one layer too high.
  expect(await placeAt(-Math.atan2(0.62, 2)), 'the layer above does not').toBe(3)
  expect((await readSave(page)).blockAt('overworld', { x: 8, y: top, z: 6 })).toMatchObject({ block: 'cobblestone' })
})

test('D-11 a low frame rate changes neither a walk nor a fall', { tag: ['@catalog:t1/D-11'] }, async ({ page }) => {
  await page.addInitScript(() => {
    const native = window.requestAnimationFrame.bind(window)
    window.requestAnimationFrame = (callback) => {
      const gap = Number(document.documentElement.dataset['catalogFrameMs'] ?? 0)
      if (gap === 0) return native(callback)
      return window.setTimeout(() => { native(callback) }, gap)
    }
  })
  // The runway ends at z = 4 above a floor ten blocks lower.
  const blocks = [
    ...box([2, 14], [GROUND - 1, GROUND - 1], [4, 15], 'stone'),
    ...box([2, 14], [GROUND - 11, GROUND - 11], [-32, 15], 'stone'),
  ]
  const run = async (frameMs: number) => {
    await openGrounded(page, { blocks })
    await page.evaluate((gap) => { document.documentElement.dataset['catalogFrameMs'] = String(gap) }, frameMs)
    await advance(page, 0.5)
    await down(page, 'KeyW')
    await advance(page, RAMP_SECS)
    const startedAt = Date.now()
    const samples = await record(page, 5)
    const wallSecs = (Date.now() - startedAt) / 1000
    await up(page, 'KeyW')
    await until(page, (value) => value.fall.grounded, 'landing below')
    const after = await advance(page, 0.5)
    const walked = samples.filter((sample) => sample.grounded && sample.y > GROUND - 0.5)
    return { samples, walked, wallSecs, after }
  }
  const usual = await run(0)
  const slow = await run(1000)
  const steps = slow.samples.slice(1).map((sample, index) => sample.secs - slow.samples[index]!.secs)
  // One frame runs at most ten ticks of 0.05 s, so game time falls behind the clock.
  expect(Math.max(...steps), 'the most one frame advances').toBeCloseTo(0.5, 6)
  expect(slow.wallSecs, 'game time falls behind').toBeGreaterThan(1.8 * (slow.samples.at(-1)!.secs - slow.samples[0]!.secs))
  expectSpeed(speedBetween(usual.walked[0]!, usual.walked.at(-1)!), WALK, 'usual frame rate')
  expectSpeed(speedBetween(slow.walked[0]!, slow.walked.at(-1)!), WALK, 'one frame a second')
  expect(usual.after.vitals.healthPoints, 'the fall hurts').toBeLessThan(20)
  expect(slow.after.vitals.healthPoints, 'the fall hurts the same').toBe(usual.after.vitals.healthPoints)
  expect(slow.after.pose.feetPosition.y).toBeCloseTo(usual.after.pose.feetPosition.y, 2)
  expect(slow.after.pose.feetPosition.x).toBeCloseTo(usual.after.pose.feetPosition.x, 2)
})

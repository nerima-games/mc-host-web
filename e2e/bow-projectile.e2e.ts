import { expect, type ConsoleMessage, type Page } from '@playwright/test'
import { catalogTags, test } from './catalog/cases/measured'
import {
  DeltaTimeSecs,
  FixedDurationSecs,
  PositionAxis,
  type Position as WorldPosition,
} from '@nerima-games/mc-kernel'
import { velocityVectorResult, type AABB, type VelocityVector } from '@nerima-games/mc-physics'
import { ARROW_PROFILE, stepProjectile, type Projectile, type ProjectileWorld } from '@nerima-games/mc-sim'
import { Result } from 'effect'

import { callQa, callQaWithFrames } from './helpers/qa'
import { startGameSession } from './helpers/session'
import { waitForSimulationProgress } from './helpers/simulation-wait'
import { FIXED_TICK_SECS } from './helpers/ticks'

const CATALOG_TAGS = catalogTags('bow-projectile')

type Position = Readonly<{ x: number; y: number; z: number }>
type InventorySlot = Readonly<{ item: string; count: number }> | null
type ProjectileSnapshot = Readonly<{
  id: string
  state: 'flying' | 'stuck' | 'despawned'
  position: Position
  velocity: Position
  ageSeconds: number
}>
type GameplaySnapshot = Readonly<{
  pose: Readonly<{
    feetPosition: Position
    yawRadians: number
    pitchRadians: number
  }>
  inventory: Readonly<{
    slots: ReadonlyArray<InventorySlot>
    durability: ReadonlyArray<Readonly<{ current: number; max: number }> | null>
  }>
  projectiles: ReadonlyArray<ProjectileSnapshot>
}>

const snapshot = (page: Page): Promise<GameplaySnapshot> =>
  callQa(page, 'gameplay.snapshot')

// The frame counter and the snapshot are read in ONE round trip. Split across
// two, they can describe different frames, and a wait that compares them is
// then reasoning about a state that never existed.
const readGameplayWithFrames = (
  page: Page,
): Promise<{ frames: number; value: GameplaySnapshot }> =>
  callQaWithFrames(page, 'gameplay.snapshot')

const itemCount = (current: GameplaySnapshot, item: string): number =>
  current.inventory.slots.reduce(
    (total, slot) => total + (slot?.item === item ? slot.count : 0),
    0,
  )

const bowDurability = (current: GameplaySnapshot): number => {
  const bowIndex = current.inventory.slots.findIndex((slot) => slot?.item === 'bow')
  const durability = current.inventory.durability[bowIndex]
  if (bowIndex < 0 || durability === null || durability === undefined) {
    throw new Error('bow fixture must provide a damageable bow')
  }
  return durability.current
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

// PHYSICS ORACLE for the bow-projectile happy path below. A real-time-driven
// charge (see the `raw`-not-`deltaSecs` comment at apps/web/tick/post-frame.ts's
// `advanceBowUse` call site) means a test cannot know the exact charge — and
// therefore the exact launch speed and landing position — that a given hold
// will produce. Instead of assuming one, this replays `stepProjectile` and
// `ARROW_PROFILE` — the SAME functions apps/web/projectile-runtime.ts's
// `advanceProjectileRuntime` calls — from the first OBSERVED (position,
// velocity) in the host's fixed ticks, and checks that the browser's own
// integration agrees with this independent replay.
//
// The world model below knows only about the QA fixture's stone wall
// (apps/web/main.ts's seedBowProjectileEncounter: x:6..10, y:62..69, z:2),
// not the surrounding procedurally generated terrain, so this oracle is valid
// only for a shot that actually lands on that wall — true for a normal,
// unstalled hold (this is the same fixture the pre-fix test hit reliably
// across repeated local runs), not necessarily true for a hold delayed enough
// to fly past it, which is a different, already-covered concern: see "still
// fires a genuinely long hold..." below for the discrete fire/no-fire
// distinction under an actual stall.
const FIXTURE_WALL_WORLD: ProjectileWorld = {
  blockBounds: (start, end) => {
    const bounds: Array<AABB> = []
    const minXi = Math.floor(Math.min(start.x, end.x))
    const maxXi = Math.floor(Math.max(start.x, end.x))
    const minYi = Math.floor(Math.min(start.y, end.y))
    const maxYi = Math.floor(Math.max(start.y, end.y))
    const minZi = Math.floor(Math.min(start.z, end.z))
    const maxZi = Math.floor(Math.max(start.z, end.z))
    for (let x = Math.max(6, minXi); x <= Math.min(10, maxXi); x += 1) {
      for (let y = Math.max(62, minYi); y <= Math.min(69, maxYi); y += 1) {
        if (minZi <= 2 && maxZi >= 2) {
          bounds.push({
            minX: PositionAxis(x),
            minY: PositionAxis(y),
            minZ: PositionAxis(2),
            maxX: PositionAxis(x + 1),
            maxY: PositionAxis(y + 1),
            maxZ: PositionAxis(3),
          })
        }
      }
    }
    return bounds
  },
  entities: [],
  isInWater: () => false,
  bounds: {
    minX: PositionAxis(-10_000),
    minY: PositionAxis(-10_000),
    minZ: PositionAxis(-10_000),
    maxX: PositionAxis(10_000),
    maxY: PositionAxis(10_000),
    maxZ: PositionAxis(10_000),
  },
}

// The QA snapshot reports plain numbers; a non-finite component means the
// snapshot itself is broken, so throwing (failing the test) is intended.
const observedPosition = (value: Position): WorldPosition =>
  Result.getOrThrow(Result.all({
    x: PositionAxis.result(value.x),
    y: PositionAxis.result(value.y),
    z: PositionAxis.result(value.z),
  }))

const observedVelocity = (value: Position): VelocityVector =>
  Result.getOrThrow(velocityVectorResult(value.x, value.y, value.z))

// Ends the replay of an arrow that misses the wall.
const MAX_FLIGHT_TICKS = 40

// The host steps a projectile by exactly one fixed tick at a time, so the replay
// takes the same steps and only float noise can separate the two landing points.
const LANDING_TOLERANCE_BLOCKS = 1e-6

const replayFlight = (observed: ProjectileSnapshot): Projectile => {
  let state: Projectile = {
    position: observedPosition(observed.position),
    velocity: observedVelocity(observed.velocity),
    ageSeconds: FixedDurationSecs(observed.ageSeconds),
    state: 'flying',
  }
  for (let tick = 0; tick < MAX_FLIGHT_TICKS && state.state === 'flying'; tick += 1) {
    state = stepProjectile(state, DeltaTimeSecs(FIXED_TICK_SECS), FIXTURE_WALL_WORLD, ARROW_PROFILE).projectile
  }
  return state
}

const distance = (a: Position, b: Position): number =>
  Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)

// Holds the game's animation frames and its clock. Each call of the returned
// function runs one frame, which sees one fixed tick of elapsed time, and
// resolves once `data-frames` has counted it. The whole flight can be shorter
// than one snapshot round trip on a loaded host, and one late frame can catch up
// on 10 ticks of it, so a free-running game can go from "not fired" straight to
// "stuck" between two reads.
const holdFramesAndClock = async (page: Page): Promise<() => Promise<void>> => {
  const held = await page.evaluateHandle(async () => {
    const request = window.requestAnimationFrame.bind(window)
    const callbacks: Array<FrameRequestCallback> = []
    const clock = { now: performance.now(), stopped: false }
    window.requestAnimationFrame = (callback) => callbacks.push(callback)
    performance.now = () => clock.now
    const frames = (): string | null => document.body.getAttribute('data-frames')
    // The game drops a callback that arrives while a frame is still running, so
    // offer the same time again until a frame is counted.
    const runFrame = async (): Promise<void> => {
      const before = frames()
      while (frames() === before) {
        await new Promise<void>((resolve) => {
          request((time) => {
            if (!clock.stopped) clock.now = Math.max(clock.now, time)
            if (frames() === before) for (const callback of callbacks.splice(0)) callback(clock.now)
            resolve()
          })
        })
      }
    }
    // The first frame counted may have started before the hold. The second one
    // starts after the clock stops and uses up all the time before that.
    await runFrame()
    clock.stopped = true
    await runFrame()
    return { clock, runFrame }
  })
  return () => held.evaluate(({ clock, runFrame }, tickMs) => {
    clock.now += tickMs
    return runFrame()
  }, FIXED_TICK_SECS * 1_000)
}

// From now on the game gets an animation frame only when the test hands one over,
// and each costs at least `stallMs` of real wall-clock time, well past
// MAX_FRAME_SECS (apps/web/main.ts).
// A CPU-throttled CDP session does not reliably reproduce this on a fast
// host — a fixture this cheap per frame stays under the clamp threshold even
// at the DevTools Protocol's 20x throttling ceiling — so this simulates the
// stall directly instead of relying on CPU throttling to induce one.
// `finishFrame` resolves once `data-frames` has counted one more frame.
// `release` lets the game run freely again.
const holdStalledFrames = async (
  page: Page,
  stallMs: number,
): Promise<{ finishFrame: () => Promise<void>; release: () => Promise<void> }> => {
  const held = await page.evaluateHandle((ms: number) => {
    const request = window.requestAnimationFrame.bind(window)
    const callbacks: Array<FrameRequestCallback> = []
    window.requestAnimationFrame = (callback) => callbacks.push(callback)
    const frames = (): string | null => document.body.getAttribute('data-frames')
    return {
      // The game drops a callback that arrives while a frame is still running, and
      // counts a frame shortly before it ends, so hand over until the count moves.
      finishFrame: async (): Promise<void> => {
        const before = frames()
        while (frames() === before) {
          await new Promise<void>((resolve) => {
            request((time) => {
              if (frames() === before) {
                const stallUntil = performance.now() + ms
                while (performance.now() < stallUntil) { /* hold the main thread so real elapsed time exceeds the clamp */ }
                for (const callback of callbacks.splice(0)) callback(time)
              }
              resolve()
            })
          })
        }
      },
      release: (): void => {
        window.requestAnimationFrame = request
        for (const callback of callbacks.splice(0)) request(callback)
      },
    }
  }, stallMs)
  return {
    finishFrame: () => held.evaluate(({ finishFrame }) => finishFrame()),
    release: () => held.evaluate(({ release }) => release()),
  }
}

// A real-time-driven charge means the hold below cannot be guaranteed to
// produce an exact, pre-known chargeSecs — see the PHYSICS ORACLE comment above
// for why the landing-position assertion is a replay rather than an absolute box.
test('charges, fires, and embeds an arrow while settling inventory wear', { tag: CATALOG_TAGS.concat('@ledger:combat/bow') }, async ({ page }) => {
  const consoleErrors: Array<string> = []
  const pageErrors: Array<string> = []
  page.on('console', (message: ConsoleMessage) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error: Error) => pageErrors.push(`${error.name}: ${error.message}`))

  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

  const seeded = await callQa<GameplaySnapshot>(page, 'gameplay.seedBowProjectileEncounter')
  const initialArrowCount = itemCount(seeded, 'arrow')
  const initialBowDurability = bowDurability(seeded)
  expect(initialArrowCount).toBeGreaterThan(0)
  expect(seeded.projectiles).toEqual([])

  // hover() BEFORE grantPointerLock(), matching every other e2e file's order
  // (this file was the one place it was reversed). Reversed, hover()'s
  // synthetic mousemove (a jump from wherever Playwright last left the
  // cursor to the canvas center) lands after the fake `pointerlockchange`,
  // and mc-render's input-service.js `withPointerDelta` is gated on
  // `isLocked` alone — verified by reading that gate — so it accepts the
  // jump as a real look delta. A genuine `requestPointerLock()` grant never
  // produces an analogous cursor teleport, so this ordering bug cannot
  // reproduce during real play.
  await page.locator('#game-canvas').hover()
  await grantPointerLock(page)
  await page.mouse.down({ button: 'right' })
  await page.waitForTimeout(350)
  const charged = await snapshot(page)
  expect(charged.projectiles).toEqual([])
  expect(itemCount(charged, 'arrow')).toBe(initialArrowCount)
  expect(bowDurability(charged)).toBe(initialBowDurability)
  const runNextFrame = await holdFramesAndClock(page)
  await page.mouse.up({ button: 'right' })

  const flight: Array<ProjectileSnapshot> = []
  const landed = await waitForSimulationProgress(
    page,
    async () => {
      await runNextFrame()
      const current = await readGameplayWithFrames(page)
      const projectile = current.value.projectiles[0]
      if (projectile?.state === 'flying' && projectile.ageSeconds !== flight.at(-1)?.ageSeconds) {
        flight.push(projectile)
      }
      return current
    },
    (current) => current.projectiles.some(({ state }) => state === 'stuck'),
    { description: 'bow arrow embedding in the wall', pollIntervalsMs: [0] },
  )
  expect(itemCount(landed, 'arrow')).toBe(initialArrowCount - 1)
  expect(bowDurability(landed)).toBe(initialBowDurability - 1)
  expect(landed.projectiles).toHaveLength(1)
  const stuckProjectile = landed.projectiles[0]!

  expect(flight.length).toBeGreaterThan(1)
  expect(new Set(flight.map(({ id }) => id))).toEqual(new Set([stuckProjectile.id]))
  expect(stuckProjectile.position.z).toBeLessThan(seeded.pose.feetPosition.z)

  const prediction = replayFlight(flight[0]!)
  expect(prediction.state).toBe('stuck')
  expect(distance(prediction.position, stuckProjectile.position)).toBeLessThanOrEqual(LANDING_TOLERANCE_BLOCKS)

  expect(pageErrors).toEqual([])
  expect(consoleErrors).toEqual([])
})

test('still fires a genuinely long hold when every frame stalls well past the physics clamp', { tag: CATALOG_TAGS }, async ({ page }) => {
  const consoleErrors: Array<string> = []
  const pageErrors: Array<string> = []
  page.on('console', (message: ConsoleMessage) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error: Error) => pageErrors.push(`${error.name}: ${error.message}`))

  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

  const seeded = await callQa<GameplaySnapshot>(page, 'gameplay.seedBowProjectileEncounter')
  const initialArrowCount = itemCount(seeded, 'arrow')
  expect(initialArrowCount).toBeGreaterThan(0)

  // The first frames after boot and after the fixture moves the player build the
  // surrounding chunks. Let them finish before stalling, so every stalled frame
  // costs the stall rather than the loading.
  const framesDrawn = async (): Promise<number> => Number(await page.locator('body').getAttribute('data-frames'))
  const framesAtSeed = await framesDrawn()
  await waitForSimulationProgress(page, async () => {
    const frames = await framesDrawn()
    return { frames, value: frames }
  }, (frames) => frames > framesAtSeed + 30, { description: 'frames after seeding the encounter' })
  const stalled = await holdStalledFrames(page, 600)

  // Same order as the test above, for consistency; this test does
  // not assert aim, so it was never sensitive to the bug.
  await page.locator('#game-canvas').hover()
  await grantPointerLock(page)
  // Exactly one frame reads the held button: the first finish ends any frame that
  // began before the press, so the second can only finish one that began after it.
  // That one stalled frame is past mx-gameplay's 0.1s minimum charge, while a charge
  // read from a delta clamped to MAX_FRAME_SECS=0.05s is not, and fires nothing.
  await stalled.finishFrame()
  await page.mouse.down({ button: 'right' })
  await stalled.finishFrame()
  await page.mouse.up({ button: 'right' })
  await stalled.release()

  await expect.poll(async () => {
    const current = await snapshot(page)
    return current.projectiles.length
  }, { timeout: 30_000 }).toBeGreaterThan(0)

  const fired = await snapshot(page)
  expect(itemCount(fired, 'arrow')).toBe(initialArrowCount - 1)

  expect(pageErrors).toEqual([])
  expect(consoleErrors).toEqual([])
})

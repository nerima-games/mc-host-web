import { expect, type JSHandle, type Page } from '@playwright/test'

import { callQa } from '../../helpers/qa'
import { startGameSession } from '../../helpers/session'
import { FIXED_TICK_SECS } from '../../helpers/ticks'
import { test } from '../cases/measured'

/**
 * Catalog case t2/M-05: walking, jumping, falling, mining and shooting come out the
 * same whether the display draws 30, 60, 120 or 144 frames a second. The test hands
 * the game its frames and its clock, so a slow machine still sees the exact rate.
 */

const RATES = [30, 60, 120, 144] as const
// One frame for each tick: the course the simulation takes with nothing left to interpolate.
const REFERENCE_HZ = 1 / FIXED_TICK_SECS
const POSITION_TOLERANCE_BLOCKS = 1e-6

type Point = { readonly x: number; readonly y: number; readonly z: number }
type Sample = {
  readonly tick: number
  readonly feet: Point
  readonly grounded: boolean
  readonly healthPoints: number
  readonly breaks: number
  readonly arrows: ReadonlyArray<Point & { readonly state: string }>
}
type Snapshot = {
  readonly pose: { readonly feetPosition: Point }
  readonly fall: { readonly grounded: boolean }
  readonly vitals: { readonly healthPoints: number }
  readonly environmentalContact: { readonly simulationElapsedSecs: number }
  readonly projectiles: ReadonlyArray<{ readonly state: string; readonly position: Point }>
}
type Display = { readonly draw: (frameMs: number, frames: number) => Promise<Sample[]> }

const lockPointer = async (page: Page): Promise<void> => {
  await page.locator('#game-canvas').hover()
  await page.evaluate(() => {
    const canvas = document.querySelector('#game-canvas')
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => canvas })
    document.dispatchEvent(new Event('pointerlockchange'))
  })
}

/** From now on the game draws, and its clock moves, only when `draw` says so. */
const holdDisplay = (page: Page): Promise<JSHandle<Display>> => page.evaluateHandle(async (tickSecs) => {
  const request = window.requestAnimationFrame.bind(window)
  const waiting: FrameRequestCallback[] = []
  const clock = { now: performance.now(), stopped: false }
  window.requestAnimationFrame = (callback) => waiting.push(callback)
  performance.now = () => clock.now
  const drawn = (): string | null => document.body.getAttribute('data-frames')
  // The game drops a callback that arrives while a frame is still running, so the
  // same time is offered again until a frame is counted.
  const runFrame = async (): Promise<void> => {
    const before = drawn()
    while (drawn() === before) {
      await new Promise<void>((resolve) => {
        request((time) => {
          if (!clock.stopped) clock.now = Math.max(clock.now, time)
          if (drawn() === before) for (const callback of waiting.splice(0)) callback(clock.now)
          resolve()
        })
      })
    }
  }
  const sample = async () => {
    const result = await window.__NERIMA_GAMES_QA__!.dispatch('gameplay', 'snapshot', null)
    if (result._tag === 'Failure') throw new Error(`gameplay.snapshot failed: ${JSON.stringify(result.error)}`)
    const { pose, fall, vitals, environmentalContact, projectiles } = result.value as Snapshot
    return {
      tick: Math.round(environmentalContact.simulationElapsedSecs / tickSecs),
      feet: pose.feetPosition,
      grounded: fall.grounded,
      healthPoints: vitals.healthPoints,
      breaks: Number(document.querySelector('#game-canvas')?.getAttribute('data-breaks-requested') ?? 0),
      arrows: projectiles.map(({ state, position }) => ({ state, ...position })),
    }
  }
  // The first frame counted may have started before the hold; the second uses up the time before it.
  await runFrame()
  clock.stopped = true
  await runFrame()
  return {
    draw: async (frameMs: number, frames: number) => {
      const samples = []
      for (let frame = 0; frame < frames; frame += 1) {
        clock.now += frameMs
        await runFrame()
        samples.push(await sample())
      }
      return samples
    },
  }
}, FIXED_TICK_SECS)

/** Draws `secs` of game time at `hz` frames a second. */
type Draw = (secs: number) => Promise<Sample[]>

type Action = {
  readonly name: string
  /** A fixture command, and whether the player still has to come to rest on it. */
  readonly seed: string
  readonly settles: boolean
  readonly act: (page: Page, draw: Draw) => Promise<Sample[]>
  /** Proves that the reference run did the thing at all. */
  readonly happened: (samples: ReadonlyArray<Sample>, start: Sample) => boolean
}

const ACTIONS: ReadonlyArray<Action> = [
  {
    name: 'walking',
    seed: 'gameplay.seedSmokeGroundingEncounter',
    settles: true,
    act: async (page, draw) => {
      await page.keyboard.down('KeyW')
      const walked = await draw(1.5)
      await page.keyboard.up('KeyW')
      return [...walked, ...await draw(0.5)]
    },
    happened: (samples, start) => Math.hypot(samples.at(-1)!.feet.x - start.feet.x, samples.at(-1)!.feet.z - start.feet.z) > 5,
  },
  {
    name: 'jumping',
    seed: 'gameplay.seedSmokeGroundingEncounter',
    settles: true,
    act: async (page, draw) => {
      await page.keyboard.down('Space')
      const rising = await draw(0.1)
      await page.keyboard.up('Space')
      return [...rising, ...await draw(1.4)]
    },
    happened: (samples, start) => Math.max(...samples.map(({ feet }) => feet.y)) > start.feet.y + 1 && samples.at(-1)!.grounded,
  },
  {
    name: 'falling',
    seed: 'gameplay.seedDamagingFall',
    settles: false,
    act: (_page, draw) => draw(2),
    happened: (samples, start) => samples.at(-1)!.grounded && samples.at(-1)!.healthPoints < start.healthPoints,
  },
  {
    name: 'mining',
    seed: 'gameplay.seedCreativeBreakEncounter',
    settles: true,
    act: async (page, draw) => {
      await page.mouse.down({ button: 'left' })
      // Stone takes 7.5 s without a pickaxe.
      const mined = await draw(9)
      await page.mouse.up({ button: 'left' })
      return mined
    },
    happened: (samples, start) => samples.at(-1)!.breaks > start.breaks,
  },
  {
    name: 'shooting a bow',
    seed: 'gameplay.seedBowProjectileEncounter',
    settles: true,
    act: async (page, draw) => {
      await page.mouse.down({ button: 'right' })
      const drawing = await draw(0.5)
      await page.mouse.up({ button: 'right' })
      return [...drawing, ...await draw(2)]
    },
    happened: (samples) => samples.at(-1)!.arrows.some(({ state }) => state === 'stuck'),
  },
]

const apart = (a: Point, b: Point): boolean => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) > POSITION_TOLERANCE_BLOCKS

/** What differs between two samples of the same tick, or nothing. */
const difference = (expected: Sample, actual: Sample, from: { expected: Sample; actual: Sample }): string | undefined => {
  if (apart(expected.feet, actual.feet)) return `feet at ${JSON.stringify(actual.feet)}, not ${JSON.stringify(expected.feet)}`
  if (expected.grounded !== actual.grounded) return `grounded is ${String(actual.grounded)}`
  if (expected.healthPoints !== actual.healthPoints) return `health is ${String(actual.healthPoints)}, not ${String(expected.healthPoints)}`
  const breaks = { expected: expected.breaks - from.expected.breaks, actual: actual.breaks - from.actual.breaks }
  if (breaks.expected !== breaks.actual) return `${String(breaks.actual)} blocks broken, not ${String(breaks.expected)}`
  const arrowsDiffer = expected.arrows.length !== actual.arrows.length
    || expected.arrows.some((arrow, index) => arrow.state !== actual.arrows[index]!.state || apart(arrow, actual.arrows[index]!))
  return arrowsDiffer ? `arrows ${JSON.stringify(actual.arrows)}, not ${JSON.stringify(expected.arrows)}` : undefined
}

for (const action of ACTIONS) {
  test(`M-05 ${action.name} does not depend on the refresh rate`, { tag: ['@catalog:t2/M-05'] }, async ({ page }) => {
    await startGameSession(page)
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
    await callQa(page, action.seed)
    await lockPointer(page)
    const display = await holdDisplay(page)
    const drawAt = (hz: number): Draw => (secs) =>
      display.evaluate(({ draw }, [frameMs, frames]) => draw(frameMs, frames), [1_000 / hz, Math.round(secs * hz)] as const)

    const run = async (hz: number): Promise<{ start: Sample; samples: Sample[] }> => {
      // Every run begins the same few milliseconds after a tick.
      const [first] = await display.evaluate(({ draw }) => draw(1, 1))
      let latest = first!
      for (let step = 0; step < 60 && latest.tick === first!.tick; step += 1) {
        latest = (await display.evaluate(({ draw }) => draw(1, 1)))[0]!
      }
      expect(latest.tick, 'the held clock moves the game').toBeGreaterThan(first!.tick)
      await callQa(page, action.seed)
      if (action.settles) expect((await drawAt(REFERENCE_HZ)(2)).at(-1)!.grounded, 'the player stands on the fixture').toBe(true)
      const [start] = await display.evaluate(({ draw }) => draw(1, 1))
      return { start: start!, samples: await action.act(page, drawAt(hz)) }
    }

    const reference = await run(REFERENCE_HZ)
    expect(action.happened(reference.samples, reference.start), `${action.name} happens at one frame a tick`).toBe(true)
    const defects: string[] = []
    for (const hz of RATES) {
      const { start, samples } = await run(hz)
      // Several frames show the same tick; the last one of each is compared.
      const byTick = new Map(samples.map((sample) => [sample.tick - start.tick, sample]))
      const ticks = { expected: reference.samples.at(-1)!.tick - reference.start.tick, actual: samples.at(-1)!.tick - start.tick }
      if (ticks.expected !== ticks.actual) {
        defects.push(`${String(hz)} Hz: ${String(ticks.actual)} ticks passed, not ${String(ticks.expected)}`)
        continue
      }
      for (const expected of reference.samples) {
        const tick = expected.tick - reference.start.tick
        const actual = byTick.get(tick)
        const found = actual === undefined
          ? 'the tick was never on screen'
          : difference(expected, actual, { expected: reference.start, actual: start })
        if (found === undefined) continue
        defects.push(`${String(hz)} Hz, tick ${String(tick)}: ${found}`)
        break
      }
    }
    expect(defects, `${String(RATES.length)} refresh rates`).toEqual([])
  })
}

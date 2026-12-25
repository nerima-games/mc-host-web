import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { expect, type JSHandle, type Page } from '@playwright/test'

import type { SessionState } from '../../../../apps/web/session-persistence'
import { savedWorld, type SceneBlock } from '../../../../test/fixtures/catalog-save'
import { readFixture } from '../../../helpers/open-fixture'
import { approvedBaseline, compareImages, MAX_DIFFERENCE } from '../../../screens/compare'
import { test } from '../../cases/measured'
import { openScene } from '../save-fixture'
import { waitForWorld } from '../sky-scene'

const BASE = 'F01'
const BASELINES = 'e2e/catalog/exec/t1/baselines/s13-screens'
/** The clock starts at midnight and a day has 24000 ticks. */
const NOON_TICKS = 12_000

/** High above the terrain, and wide enough that nothing else is in the view of a player who looks down. */
const FLOOR_Y = 200
const FLOOR: ReadonlyArray<SceneBlock> = Array.from({ length: 13 * 13 }, (_, index) => ({
  dimension: 'overworld',
  at: { x: 1 + index % 13, y: FLOOR_Y, z: 1 + Math.floor(index / 13) },
  block: 'stone',
}))

const openWithFpsShown = async (page: Page): Promise<void> => {
  const base = readFixture(BASE)
  const { state } = savedWorld(base.records, base.sessionId)
  await openScene(page, BASE, {
    settings: { showFps: true },
    difficulty: 'peaceful',
    slots: [],
    blocks: FLOOR,
    state: {
      player: { feetPosition: { x: 7.5, y: FLOOR_Y + 1, z: 7.5 }, yawRadians: 0, pitchRadians: -80 * Math.PI / 180 } as SessionState['player'],
      time: { ...state.time, ticks: NOON_TICKS },
    },
  })
  await waitForWorld(page)
  await expect(page.locator('#fps-counter')).toBeVisible()
}

/** One animation frame: when it ran, how many frames the game had drawn, and what the display said. */
type Seen = { readonly secs: number; readonly drawn: number; readonly shown: number }

const watchFrames = (page: Page, secs: number): Promise<ReadonlyArray<Seen>> => page.evaluate((length) =>
  new Promise<Seen[]>((resolve) => {
    const seen: Seen[] = []
    const read = (millis: number): void => {
      seen.push({
        secs: millis / 1000,
        drawn: Number(document.body.getAttribute('data-frames')),
        shown: Number(document.querySelector('#fps-value')!.textContent),
      })
      if (seen.at(-1)!.secs - seen[0]!.secs >= length) resolve(seen)
      else requestAnimationFrame(read)
    }
    requestAnimationFrame(read)
  }), secs)

type Second = { readonly from: number; readonly to: number; readonly rate: number }

/** Each stretch of one second or a little more, by the indices of the frames it runs between. */
const secondsOf = (seen: ReadonlyArray<Seen>): ReadonlyArray<Second> => seen.flatMap((start, from) => {
  const to = seen.findIndex(({ secs }) => secs - start.secs >= 1)
  return to === -1 ? [] : [{ from, to, rate: (seen[to]!.drawn - start.drawn) / (seen[to]!.secs - start.secs) }]
})

/** The rates a display renewed after every second may be showing at frame `at`: the second is over and the one after it is not. */
const possibleRates = (seconds: ReadonlyArray<Second>, at: number): ReadonlyArray<number> => seconds
  .filter(({ to }) => to <= at && (seconds[to]?.to ?? at) >= at)
  .map(({ rate }) => rate)

type Display = { readonly draw: (hz: number, secs: number) => Promise<string | null> }

/** From now on the game draws, and its clock moves, only when `draw` says so. */
const holdDisplay = (page: Page): Promise<JSHandle<Display>> => page.evaluateHandle(async () => {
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
  // The first frame counted may have started before the hold; the second uses up the time before it.
  await runFrame()
  clock.stopped = true
  await runFrame()
  return {
    draw: async (hz: number, secs: number) => {
      for (let frame = 0; frame < Math.ceil(hz * secs); frame += 1) {
        clock.now += 1000 / hz
        await runFrame()
      }
      return document.querySelector('#fps-counter')!.textContent
    },
  }
})

/** Compares against the lane's baseline; without one a person approved, the case fails. */
const expectApprovedImage = async (name: string, image: Buffer): Promise<void> => {
  await test.info().attach(`${name}.png`, { body: image, contentType: 'image/png' })
  const [baseline, approvals] = await Promise.all([`${name}.png`, 'approvals.json'].map((file) =>
    readFile(path.join(BASELINES, file)).catch(() => undefined)))
  const approval = baseline === undefined || approvals === undefined
    ? undefined
    : approvedBaseline(JSON.parse(approvals.toString('utf8')), name, baseline)
  expect.soft(approval, `${name}: no approved baseline in ${BASELINES}`).toBeDefined()
  if (approval !== undefined) expect.soft(compareImages(image, baseline!).fraction, `${name}: difference from the baseline`).toBeLessThanOrEqual(MAX_DIFFERENCE)
}

test('T-07 the FPS display follows the frames the game draws', { tag: ['@catalog:t1/T-07'] }, async ({ page }) => {
  await openWithFpsShown(page)
  const seen = await watchFrames(page, 10)
  await test.info().attach('frames', { body: JSON.stringify(seen), contentType: 'application/json' })
  const seconds = secondsOf(seen)
  const checked = seen.flatMap(({ secs, shown }, at) => {
    // Until a whole second and the one after it have been seen, a rate from before the watch may still be up.
    if (secs - seen[0]!.secs < 3) return []
    const rates = possibleRates(seconds, at)
    return [{ secs, shown, least: Math.min(...rates), most: Math.max(...rates) }]
  })
  expect(checked.length, 'frames compared').toBeGreaterThan(0)
  // One for the rounding and one frame for where the second is cut.
  expect(checked.filter(({ shown, least, most }) => shown < least - 1.5 || shown > most + 1.5), 'figures no second of the frames gives').toEqual([])
})

test('T-07 the FPS display gives the exact rate and looks as approved', { tag: ['@catalog:t1/T-07'] }, async ({ page }) => {
  await openWithFpsShown(page)
  const display = await holdDisplay(page)
  // Two seconds and a frame: the last whole second then holds no frame of the rate before.
  for (const hz of [144, 30, 60]) {
    expect(await display.evaluate((held, rate) => held.draw(rate, 2.1), hz), `at ${String(hz)} frames a second`).toBe(`FPS: ${String(hz)}`)
  }
  // Down to the control guide, which is no part of the display.
  await expectApprovedImage('T-07-fps', await page.screenshot({ clip: { x: 1080, y: 0, width: 200, height: 24 } }))
  // A figure over a shorter stretch would have reached the new rate by now.
  expect(await display.evaluate((held) => held.draw(30, 0.9)), 'less than a second after the change').not.toBe('FPS: 30')
})

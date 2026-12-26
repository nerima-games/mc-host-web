import { expect, type Page } from '@playwright/test'

import type { HitFeedbackSnapshot } from '../apps/web/tick/hit-feedback'
import { test } from './catalog/cases/measured'
import { preserveObservedFrames, recordObservedFrame } from './helpers/frame-observation'
import { chooseGraphics } from './helpers/graphics'
import { callQa, callQaWithFrames } from './helpers/qa'
import { freezeScreen, lockOnCanvas, startWorld } from './helpers/screens'
import { waitForSimulationProgress } from './helpers/simulation-wait'

// The fixture hands out eight arrows. A tracer lives 0.12 s, so a slow frame can miss one.
const ARROWS = 8
const MIN_LINE_PIXELS = 100

type Pose = { readonly feetPosition: { readonly x: number; readonly y: number; readonly z: number }; readonly yawRadians: number; readonly pitchRadians: number }

const poseOf = async (page: Page): Promise<Pose> => (await callQa<{ readonly pose: Pose }>(page, 'gameplay.snapshot')).pose

/** Stops the screen on a frame that draws a tracer; false when the arrow's tracer came and went. */
const freezeOnTracer = (page: Page, drawnBefore: number): Promise<boolean> => page.evaluate(async (drawn) => {
  const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as {
    readonly dispatch: (namespace: string, operation: string, input: null) => Promise<{ readonly value?: unknown }>
  }
  const read = async () => (await qa.dispatch('hitFeedback', 'snapshot', null)).value as HitFeedbackSnapshot
  const deadline = performance.now() + 5_000
  while (performance.now() < deadline) {
    const { tracersActive, tracersDrawn } = await read()
    if (tracersActive > 0) {
      await qa.dispatch('screens.debug', 'freeze', null)
      if ((await read()).tracersActive > 0) return true
      await qa.dispatch('screens.debug', 'unfreeze', null)
    }
    if (tracersActive === 0 && tracersDrawn > drawn) return false
    await new Promise((resolve) => { requestAnimationFrame(resolve) })
  }
  return false
}, drawnBefore)

const captureWorld = (page: Page): Promise<Buffer> => page.screenshot({
  style: 'body *:not(#game-canvas):not(:has(#game-canvas)) { visibility: hidden !important; }',
})

/** Counts the pixels that have the tracer's pale yellow in the first picture and not in the second. */
const countLinePixels = (page: Page, withTracer: Buffer, without: Buffer): Promise<number> =>
  page.evaluate(async ([first, second]) => {
    const decode = async (base64: string): Promise<ImageData> => {
      const picture = new Image()
      picture.src = `data:image/png;base64,${base64}`
      await picture.decode()
      const context = new OffscreenCanvas(picture.width, picture.height).getContext('2d')
      if (context === null) throw new Error('Cannot inspect screenshot')
      context.drawImage(picture, 0, 0)
      return context.getImageData(0, 0, picture.width, picture.height)
    }
    const isLine = ({ data }: ImageData, offset: number): boolean => {
      const [red, green, blue] = [data[offset]!, data[offset + 1]!, data[offset + 2]!]
      return red >= 225 && green >= 205 && blue >= 150 && blue <= 235 && red - blue >= 20
    }
    const [live, gone] = [await decode(first!), await decode(second!)]
    let pixels = 0
    let changed = 0
    for (let offset = 0; offset < live.data.length; offset += 4) {
      if (isLine(live, offset) && !isLine(gone, offset)) pixels += 1
      if ([0, 1, 2].some((channel) => Math.abs(live.data[offset + channel]! - gone.data[offset + channel]!) >= 24)) changed += 1
    }
    console.log(`ARROW_OBSERVATION ${JSON.stringify({ pixels, changed, width: live.width, height: live.height })}`)
    return pixels
  }, [withTracer.toString('base64'), without.toString('base64')])

test('a player standing still sees the line of the arrow they shot', { tag: '@ledger:combat/hit-feedback' }, async ({ page }, testInfo) => {
  page.on('console', (message) => { if (message.text().startsWith('ARROW_OBSERVATION ')) console.log(message.text()) })
  await preserveObservedFrames(page)
  if (process.env['OBSERVE_FIXED_GRAPHICS'] === '1') await chooseGraphics(page, { quality: 'low', adaptive: false })
  await startWorld(page)
  await callQa(page, 'gameplay.seedBowProjectileEncounter')
  await waitForSimulationProgress(
    page,
    () => callQaWithFrames<{ readonly fall: { readonly grounded: boolean } }>(page, 'gameplay.snapshot'),
    ({ fall }) => fall.grounded,
    { description: 'the player stands on the floor' },
  )
  await lockOnCanvas(page)
  const stance = await poseOf(page)

  let frozen = false
  for (let shot = 0; shot < ARROWS && !frozen; shot += 1) {
    const { tracersDrawn } = await callQa<HitFeedbackSnapshot>(page, 'hitFeedback.snapshot')
    const watched = freezeOnTracer(page, tracersDrawn)
    await page.mouse.down({ button: 'right' })
    await page.waitForTimeout(350)
    await page.mouse.up({ button: 'right' })
    frozen = await watched
  }
  console.log(`ARROW_STATE ${JSON.stringify(await callQa<HitFeedbackSnapshot>(page, 'hitFeedback.snapshot'))}`)
  expect(frozen, 'no arrow left a tracer on a drawn frame').toBe(true)
  expect(await poseOf(page)).toEqual(stance)
  await recordObservedFrame(page, testInfo, 'arrow-live')
  const withTracer = await captureWorld(page)

  await page.evaluate(async () => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as { readonly dispatch: (namespace: string, operation: string, input: null) => Promise<unknown> }
    await qa.dispatch('screens.debug', 'unfreeze', null)
  })
  await waitForSimulationProgress(
    page,
    () => callQaWithFrames<HitFeedbackSnapshot>(page, 'hitFeedback.snapshot'),
    ({ tracersActive, particlesActive }) => tracersActive === 0 && particlesActive === 0,
    { description: 'the tracer expires' },
  )
  await freezeScreen(page)
  await recordObservedFrame(page, testInfo, 'arrow-gone')

  expect(await countLinePixels(page, withTracer, await captureWorld(page))).toBeGreaterThan(MIN_LINE_PIXELS)
})

import { expect, test, type Page } from '@playwright/test'
import { PNG } from 'pngjs'

import { E2E_DEBUG_BASE_URL } from '../../playwright.config'
import { observeBoot } from '../helpers/boot-observation'
import { preserveObservedFrames, recordObservedFrame, unfreezeObservedFrames } from '../helpers/frame-observation'
import { chooseGraphics } from '../helpers/graphics'
import { callQa } from '../helpers/qa'
import { freezeScreen } from '../helpers/screens'
import { startGameSession } from '../helpers/session'
import { recordStateChanges, setBlock, startWorld, stateChangesOf, travel } from '../helpers/world'

// The front face of a block 1.5 blocks away, seen by the 75 degree camera on a 1280x720 canvas.
const FACE = { x: 470, y: 230, width: 340, height: 340 }
// mc-render draws the outline in #fff5d6.
const OUTLINE = [255, 245, 214] as const
const EDGE_PIXELS = 313
// mc-render draws the cracks in #3b2722, with an opacity of 0.16 + 0.064 per stage.
const CRACK = [59, 39, 34] as const
const STAGE_TWO_OPACITY = 0.288

const faceOf = async (page: Page): Promise<PNG> => PNG.sync.read(await page.screenshot({ clip: FACE }))

const countPixels = (image: PNG, matches: (offset: number) => boolean): number => {
  let count = 0
  for (let y = 0; y < image.height; y += 1) {
    for (let x = 0; x < image.width; x += 1) {
      const besideCrosshair = Math.abs(FACE.x + x - 640) < 60 && Math.abs(FACE.y + y - 360) < 60
      if (!besideCrosshair && matches((y * image.width + x) * 4)) count += 1
    }
  }
  return count
}

const outlinePixels = (image: PNG): number => countPixels(image, (offset) =>
  OUTLINE.every((level, channel) => Math.abs(image.data[offset + channel]! - level) <= 12))

const observedOutline = async (page: Page): Promise<number> => {
  const image = await faceOf(page)
  const count = outlinePixels(image)
  console.log(`OUTLINE_OBSERVATION ${JSON.stringify({ count, width: image.width, height: image.height, crack: await page.locator('#game-canvas').getAttribute('data-crack-stage') })}`)
  return count
}

/** Stands the player above the terrain, 1.5 blocks in front of one block. */
const faceBlock = async (page: Page, block: string): Promise<{ readonly look: (yawRadians: number) => Promise<void> }> => {
  const { pose } = await callQa<{ readonly pose: { readonly feetPosition: { readonly x: number; readonly z: number } } }>(page, 'gameplay.snapshot')
  const x = Math.floor(pose.feetPosition.x / 16) * 16 + 8
  const z = Math.floor(pose.feetPosition.z / 16) * 16 + 8
  await setBlock(page, { block: 'stone', x, y: 200, z })
  await setBlock(page, { block, x, y: 202, z: z - 2 })
  const look = (yawRadians: number): Promise<void> =>
    travel(page, { x, z, pose: { y: 201, yawRadians, pitchRadians: 0 } })
  await look(0)
  return { look }
}

test.use({ baseURL: E2E_DEBUG_BASE_URL })

test('outlines the block under the crosshair and nothing else', { tag: '@audit:RN4/block-outline' }, async ({ page }, testInfo) => {
  await observeBoot(page)
  await startWorld(page, `outline-${crypto.randomUUID()}`)
  const { look } = await faceBlock(page, 'end_stone')

  await expect.poll(async () => observedOutline(page), { message: 'the four edges of the face are drawn' })
    .toBeGreaterThan(EDGE_PIXELS * 2)
  await testInfo.attach('aimed', { body: await page.screenshot(), contentType: 'image/png' })

  await look(Math.PI)
  await expect.poll(async () => outlinePixels(await faceOf(page)), { message: 'no outline without a target' })
    .toBeLessThan(EDGE_PIXELS / 4)

  recordStateChanges(testInfo, await stateChangesOf(page))
})

test('the cracks grow while the block is mined and leave when the mining stops', { tag: '@audit:RN4/break-cracks' }, async ({ page }, testInfo) => {
  await observeBoot(page)
  await preserveObservedFrames(page)
  if (process.env['OBSERVE_FIXED_GRAPHICS'] === '1') await chooseGraphics(page, { quality: 'low', adaptive: false })
  await startGameSession(page, `cracks-${crypto.randomUUID()}`)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await faceBlock(page, 'end_stone')
  const canvas = page.locator('#game-canvas')
  await expect.poll(async () => observedOutline(page)).toBeGreaterThan(EDGE_PIXELS * 2)
  await expect(canvas).toHaveAttribute('data-crack-stage', '0')
  const whole = await faceOf(page)
  await freezeScreen(page)
  await recordObservedFrame(page, testInfo, 'cracks-before', FACE, 'zero')
  await unfreezeObservedFrames(page)
  const crackPixels = (image: PNG): number => countPixels(image, (offset) => {
    const distances = CRACK.map((level, channel) => whole.data[offset + channel]! - level)
    const farthest = distances.reduce((best, distance, channel) =>
      Math.abs(distance) > Math.abs(distances[best]!) ? channel : best, 0)
    const distance = distances[farthest]!
    const shift = (whole.data[offset + farthest]! - image.data[offset + farthest]!) * Math.sign(distance)
    return shift > Math.abs(distance) * STAGE_TWO_OPACITY / 2
  })
  let lastObservedStage: number | undefined
  const stageOf = async (): Promise<number> => {
    const stage = Number(await canvas.getAttribute('data-crack-stage'))
    if (stage !== lastObservedStage) console.log(`CRACK_STAGE_OBSERVATION ${stage}`)
    lastObservedStage = stage
    return stage
  }

  await canvas.hover()
  await page.evaluate(() => {
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => document.querySelector('#game-canvas') })
    document.dispatchEvent(new Event('pointerlockchange'))
  })
  await page.mouse.down({ button: 'left' })
  let earlier = { stage: 0, pixels: 0 }
  try {
    for (const goal of [2, 4, 6]) {
      await expect.poll(stageOf, { intervals: [50], timeout: 60_000 })
        .toBeGreaterThanOrEqual(Math.max(goal, earlier.stage + 1))
      // One picture for each stage: waiting for more pixels would let a later stage stand in for this one.
      const picture = await page.screenshot({ clip: FACE })
      const stage = await stageOf()
      const pixels = crackPixels(PNG.sync.read(picture))
      console.log(`CRACK_OBSERVATION ${JSON.stringify({ goal, stage, pixels })}`)
      if (goal === 6) {
        await freezeScreen(page)
        await recordObservedFrame(page, testInfo, 'cracks-active', FACE, 'active')
        await unfreezeObservedFrames(page)
      }
      await testInfo.attach(`stage ${String(stage)}`, { body: picture, contentType: 'image/png' })
      expect(pixels, `more cracks at stage ${String(stage)} than at stage ${String(earlier.stage)}`).toBeGreaterThan(earlier.pixels)
      earlier = { stage, pixels }
    }
  } finally {
    await page.mouse.up({ button: 'left' })
  }

  await expect(canvas).toHaveAttribute('data-crack-stage', '0')
  await freezeScreen(page)
  await recordObservedFrame(page, testInfo, 'cracks-after', FACE, 'zero')
  await unfreezeObservedFrames(page)
  await expect.poll(async () => crackPixels(await faceOf(page))).toBeLessThan(earlier.pixels / 4)

  recordStateChanges(testInfo, await stateChangesOf(page))
})

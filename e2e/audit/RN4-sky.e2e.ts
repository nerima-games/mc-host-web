import { CAMERA_FOV_DEGREES, SPYGLASS_SCALE } from '@nerima-games/mc-render'
import { expect, test, type Page } from '@playwright/test'
import { PNG } from 'pngjs'

import { E2E_DEBUG_BASE_URL } from '../../playwright.config'
import { callQa } from '../helpers/qa'
import { recordStateChanges, setBlock, startWorld, stateChangesOf, travel } from '../helpers/world'

const DAY_TICKS = 24_000
const NOON = 12_000
// mc-render's sky puts the sun (radius 8) and the moon (radius 5) 160 blocks away.
const ORBIT = 160
const SUN_RADIUS = 8
const MOON_RADIUS = 5
const TAGS = ['@audit:RN4/sky', '@ledger:survival/day-night']
type Clip = Readonly<{ x: number; y: number; width: number; height: number }>
const VIEW: Clip = { x: 440, y: 160, width: 300, height: 300 }
// Halfway between sunrise and noon, when the sun stands 45 degrees up on the +x side.
const MORNING = 9_000
const MORNING_ELEVATION = Math.PI / 4
// The resting arm fills the columns from 844 to 996 on a 1280x720 canvas.
const ARM_EDGE = { x: 844, y: 520 }
// The spyglass mask leaves a circle of 295 pixels around the centre.
const IN_LENS: Clip = { x: 360, y: 345, width: 200, height: 30 }
const ON_MASK: Clip = { x: 240, y: 345, width: 95, height: 30 }

const focalLengthOf = (fovDegrees: number): number => 360 / Math.tan((fovDegrees / 2) * (Math.PI / 180))

const diskPixels = (radius: number): number =>
  Math.PI * ((radius / ORBIT) * focalLengthOf(CAMERA_FOV_DEGREES)) ** 2

const debug = (page: Page, operation: 'setTime' | 'give', input: unknown): Promise<void> =>
  page.evaluate(async (command) => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as {
      readonly dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ _tag: string; error?: unknown }>
    }
    const result = await qa.dispatch('world.debug', command.operation, command.input)
    if (result._tag !== 'Success') throw new Error(`${command.operation} failed: ${JSON.stringify(result)}`)
  }, { operation, input })

const setTime = (page: Page, ticks: number): Promise<void> => debug(page, 'setTime', ticks)

/** The look that shows the morning sun at one pixel of the canvas. */
const lookWithMorningSunAt = (pixel: Readonly<{ x: number; y: number }>, fovDegrees: number): { yawRadians: number; pitchRadians: number } => {
  const focalLength = focalLengthOf(fovDegrees)
  const length = Math.hypot(pixel.x - 640, pixel.y - 360, focalLength)
  const right = (pixel.x - 640) / length
  const up = (360 - pixel.y) / length
  const ahead = focalLength / length
  const pitchRadians = Math.asin(Math.sin(MORNING_ELEVATION) / Math.hypot(up, ahead)) - Math.atan2(up, ahead)
  const level = ahead * Math.cos(pitchRadians) - up * Math.sin(pitchRadians)
  return { yawRadians: Math.atan2(right, level) - Math.PI / 2, pitchRadians }
}

/** Stands the player above the clouds, so that none of them crosses the sun or the moon. */
const standAboveClouds = async (page: Page): Promise<(look: { yawRadians: number; pitchRadians: number }) => Promise<void>> => {
  await expect(page.locator('#loading-root [data-mx-ui="loading"]')).toBeHidden()
  const { pose } = await callQa<{ readonly pose: { readonly feetPosition: { readonly x: number; readonly z: number } } }>(page, 'gameplay.snapshot')
  const x = Math.floor(pose.feetPosition.x / 16) * 16 + 8
  const z = Math.floor(pose.feetPosition.z / 16) * 16 + 8
  await setBlock(page, { block: 'stone', x, y: 200, z })
  return (look) => travel(page, { x, z, pose: { y: 201, ...look } })
}

/** Pixels brighter in red than the sky behind them, leaving out the crosshair. */
const litPixels = async (page: Page, minimumRed: number, clip: Clip = VIEW): Promise<number> => {
  const { data, width, height } = PNG.sync.read(await page.screenshot({ clip }))
  let lit = 0
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const besideCrosshair = Math.abs(clip.x + x - 640) < 24 && Math.abs(clip.y + y - 360) < 24
      if (!besideCrosshair && data[(y * width + x) * 4]! > minimumRed) lit += 1
    }
  }
  return lit
}

test.use({ baseURL: E2E_DEBUG_BASE_URL })

test('draws the sun at noon and the moon in the phase of the simulated night', { tag: TAGS }, async ({ page }, testInfo) => {
  await startWorld(page, `sky-${crypto.randomUUID()}`)
  const look = await standAboveClouds(page)
  await look({ yawRadians: 0, pitchRadians: 1.45 })
  const sun = diskPixels(SUN_RADIUS)
  const moon = diskPixels(MOON_RADIUS)

  // [case, tick, red level that only the disk exceeds, share of the disk that is lit]
  const scenes = [
    ['sun at noon', NOON, 200, sun],
    ['full moon', 8 * DAY_TICKS + 100, 80, moon],
    // The shadow disk sits one radius to the side and covers 39% of the moon.
    ['third night moon', 2 * DAY_TICKS + 100, 80, moon * 0.61],
    ['new moon', 4 * DAY_TICKS + 100, 80, 0],
  ] as const
  for (const [name, ticks, minimumRed, expected] of scenes) {
    await setTime(page, ticks)
    await expect.poll(async () => {
      const lit = await litPixels(page, minimumRed)
      return Math.abs(lit - expected) < moon * 0.2 + expected * 0.1
    }, { message: `${name}: about ${String(Math.round(expected))} lit pixels` }).toBe(true)
    await testInfo.attach(name, { body: await page.screenshot(), contentType: 'image/png' })
  }

  recordStateChanges(testInfo, await stateChangesOf(page))
})

test('the arm hides the half of the sun behind it', { tag: TAGS }, async ({ page }, testInfo) => {
  await startWorld(page, `sky-arm-${crypto.randomUUID()}`)
  const look = await standAboveClouds(page)
  await look(lookWithMorningSunAt(ARM_EDGE, CAMERA_FOV_DEGREES))
  // A creative world starts with items in the first four slots.
  await page.keyboard.press('Digit9')
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-first-person-hand', 'arm')
  // The disk is parallel to the screen, so it is drawn larger the farther it is from the centre.
  const offCentre = Math.hypot(ARM_EDGE.x - 640, ARM_EDGE.y - 360) / focalLengthOf(CAMERA_FOV_DEGREES)
  const half = diskPixels(SUN_RADIUS) * (1 + offCentre ** 2) / 2

  await expect.poll(async () => {
    await setTime(page, MORNING)
    const lit = await litPixels(page, 200, { x: ARM_EDGE.x - 40, y: ARM_EDGE.y - 40, width: 80, height: 80 })
    return Math.abs(lit - half) < half * 0.3
  }, { message: `about ${String(Math.round(half))} pixels of the sun beside the arm` }).toBe(true)
  await testInfo.attach('sun behind the arm', { body: await page.screenshot(), contentType: 'image/png' })

  recordStateChanges(testInfo, await stateChangesOf(page))
})

test('the spyglass shows the sun in its circle and nothing on its mask', { tag: TAGS }, async ({ page }, testInfo) => {
  await startWorld(page, `sky-spyglass-${crypto.randomUUID()}`)
  await debug(page, 'give', { item: 'spyglass', count: 1 })
  const { inventory } = await callQa<{ readonly inventory: { readonly slots: ReadonlyArray<{ readonly item: string } | null> } }>(page, 'gameplay.snapshot')
  const slot = inventory.slots.findIndex((stack) => stack?.item === 'spyglass')
  expect(slot).toBeGreaterThanOrEqual(0)
  expect(slot).toBeLessThan(9)
  const canvas = page.locator('#game-canvas')
  await canvas.hover()
  await page.evaluate(() => {
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => document.querySelector('#game-canvas') })
    document.dispatchEvent(new Event('pointerlockchange'))
  })
  // The magnified sun has a radius of 275 pixels, so it reaches from the circle over the mask.
  const look = await standAboveClouds(page)
  await look(lookWithMorningSunAt({ x: 490, y: 360 }, CAMERA_FOV_DEGREES * SPYGLASS_SCALE))
  await page.keyboard.press(`Digit${String(slot + 1)}`)
  await expect(canvas).toHaveAttribute('data-first-person-hand', 'spyglass')
  await page.mouse.down({ button: 'right' })
  try {
    await expect(canvas).toHaveAttribute('data-fov-scale', String(SPYGLASS_SCALE))
    await expect(page.locator('#hud-root')).toBeHidden()
    await expect.poll(async () => {
      await setTime(page, MORNING)
      return await litPixels(page, 200, IN_LENS) / (IN_LENS.width * IN_LENS.height)
    }, { message: 'the sun fills the circle' }).toBeGreaterThan(0.9)
    await setTime(page, MORNING)
    expect(await litPixels(page, 200, ON_MASK), 'the mask covers the sun').toBe(0)
    await testInfo.attach('spyglass', { body: await page.screenshot(), contentType: 'image/png' })
  } finally {
    await page.mouse.up({ button: 'right' })
  }

  recordStateChanges(testInfo, await stateChangesOf(page))
})

import { CAMERA_FOV_DEGREES, SPYGLASS_SCALE } from '@nerima-games/mc-render'
import { expect, test } from '@playwright/test'

import { E2E_DEBUG_BASE_URL } from '../../playwright.config'
import { callQa } from '../helpers/qa'
import { debug, diskPixels, focalLengthOf, litPixels, lookWithMorningSunAt, MOON_RADIUS, MORNING, setTime, standAboveClouds, SUN_RADIUS, type Clip } from '../helpers/sky'
import { recordStateChanges, startWorld, stateChangesOf } from '../helpers/world'

const DAY_TICKS = 24_000
const NOON = 12_000
const TAGS = ['@audit:RN4/sky', '@ledger:survival/day-night']
// The resting arm fills the columns from 844 to 996 on a 1280x720 canvas.
const ARM_EDGE = { x: 844, y: 520 }
// The spyglass mask leaves a circle of 295 pixels around the centre.
const IN_LENS: Clip = { x: 360, y: 345, width: 200, height: 30 }
const ON_MASK: Clip = { x: 240, y: 345, width: 95, height: 30 }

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
    await expect(page.locator('#session-onboarding')).toBeHidden()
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

  await expect(page.locator('#session-onboarding')).toBeVisible()

  recordStateChanges(testInfo, await stateChangesOf(page))
})

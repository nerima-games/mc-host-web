import { CAMERA_FOV_DEGREES } from '@nerima-games/mc-render'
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
const VIEW = { x: 440, y: 160, width: 300, height: 300 }

const diskPixels = (radius: number, viewportHeight: number): number => {
  const focalLength = viewportHeight / 2 / Math.tan((CAMERA_FOV_DEGREES / 2) * (Math.PI / 180))
  return Math.PI * ((radius / ORBIT) * focalLength) ** 2
}

const setTime = (page: Page, ticks: number): Promise<void> =>
  page.evaluate(async (input) => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as {
      readonly dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ _tag: string; error?: unknown }>
    }
    const result = await qa.dispatch('world.debug', 'setTime', input)
    if (result._tag !== 'Success') throw new Error(`setTime failed: ${JSON.stringify(result)}`)
  }, ticks)

/** Pixels brighter in red than the sky behind them, leaving out the crosshair. */
const litPixels = async (page: Page, minimumRed: number): Promise<number> => {
  const { data, width, height } = PNG.sync.read(await page.screenshot({ clip: VIEW }))
  let lit = 0
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const besideCrosshair = Math.abs(VIEW.x + x - 640) < 24 && Math.abs(VIEW.y + y - 360) < 24
      if (!besideCrosshair && data[(y * width + x) * 4]! > minimumRed) lit += 1
    }
  }
  return lit
}

test.use({ baseURL: E2E_DEBUG_BASE_URL })

test('draws the sun at noon and the moon in the phase of the simulated night', { tag: ['@audit:RN4/sky', '@ledger:survival/day-night'] }, async ({ page }, testInfo) => {
  await startWorld(page, `sky-${crypto.randomUUID()}`)
  const { pose } = await callQa<{ readonly pose: { readonly feetPosition: { readonly x: number; readonly z: number } } }>(page, 'gameplay.snapshot')
  const x = Math.floor(pose.feetPosition.x / 16) * 16 + 8
  const z = Math.floor(pose.feetPosition.z / 16) * 16 + 8
  // Above the clouds, so that none of them crosses the disks.
  await setBlock(page, { block: 'stone', x, y: 200, z })
  await travel(page, { x: x + 0.5, z: z + 0.5, pose: { y: 201, yawRadians: 0, pitchRadians: 1.45 } })
  const sun = diskPixels(SUN_RADIUS, 720)
  const moon = diskPixels(MOON_RADIUS, 720)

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

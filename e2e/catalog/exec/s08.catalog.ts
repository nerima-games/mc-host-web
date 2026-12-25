import { expect, type Page } from '@playwright/test'
import { blockIdOf } from '@nerima-games/mc-kernel'
import { CROP_REGISTRY, CROP_TYPES } from '@nerima-games/mc-sim'
import { Option, Result } from 'effect'

import { autopilotObservation, countOf } from '../../drivers/exec/observation.ts'
import { ensurePointerLock, lookAtPoint } from '../../drivers/navigate.ts'
import { callQa } from '../../helpers/qa'
import { test } from '../cases/measured.ts'
import { openScene } from './save-fixture'
import { openSave, waitForWorld } from './sky-scene'

const FEET = { x: 8.5, y: 200, z: 8.5 }
const SOIL = { x: 8, y: 199, z: 6 }
const PLANT = { ...SOIL, y: SOIL.y + 1 }

type Crops = {
  readonly farming: {
    readonly crops: ReadonlyArray<{ readonly crop: string; readonly position: unknown; readonly growthSecs: number }>
  }
}

const crops = async (page: Page): Promise<Crops['farming']['crops']> =>
  (await callQa<Crops>(page, 'gameplay.snapshot')).farming.crops

for (const type of CROP_TYPES) {
  const crop = CROP_REGISTRY[type]
  test(`t2/G-19 plants, grows and harvests ${type}`, { tag: '@catalog:t2/G-19' }, async ({ page }) => {
    await openSave(page, [{ item: crop.seed, count: 1 }], {
      blocks: [
        [8, 199, 8, Option.getOrThrow(blockIdOf('stone'))],
        [SOIL.x, SOIL.y, SOIL.z, Option.getOrThrow(blockIdOf(crop.soil))],
      ],
      feetPosition: FEET,
      ticks: 6000,
    })
    await page.keyboard.press('Digit1')
    await ensurePointerLock(page)
    await lookAtPoint(page, { x: SOIL.x + 0.5, y: SOIL.y + 1, z: SOIL.z + 0.5 })
    await page.mouse.down({ button: 'right' })
    await page.mouse.up({ button: 'right' })
    await expect
      .poll(() => crops(page), { message: `${crop.seed} was not planted on ${crop.soil}` })
      .toMatchObject([{ crop: type, position: PLANT }])
    expect(countOf(await autopilotObservation(page), crop.seed)).toBe(0)

    await expect
      .poll(async () => (await crops(page))[0]?.growthSecs, {
        timeout: crop.maturitySecs * 1_500,
        intervals: [5_000],
      })
      .toBe(crop.maturitySecs)

    await lookAtPoint(page, { x: PLANT.x + 0.5, y: PLANT.y + 0.5, z: PLANT.z + 0.5 })
    await page.mouse.down()
    await expect.poll(() => crops(page), { timeout: 30_000 }).toHaveLength(0)
    await page.mouse.up()
    for (const stack of Result.getOrThrow(crop.guaranteedMatureYield)) {
      await expect
        .poll(async () => countOf(await autopilotObservation(page), stack.item))
        .toBeGreaterThanOrEqual(stack.count)
    }
  })
}

/** A day is 24000 ticks here and noon is half way through it. */
const TIMES = { morning: 6000, noon: 12_000, evening: 18_000, night: 0 } as const
const WEATHERS = ['clear', 'rain', 'thunder'] as const

/** High enough that the upper half of the screen is sky alone. */
const openSky = async (page: Page, ticks: number, weather: typeof WEATHERS[number]): Promise<void> => {
  await openScene(page, 'F01', {
    blocks: [{ dimension: 'overworld', at: { x: 8, y: 229, z: 8 }, block: 'stone' }],
    state: {
      player: { feetPosition: { x: 8.5, y: 230, z: 8.5 }, yawRadians: 0, pitchRadians: 0 },
      time: { ticks, dayLengthTicks: 24_000 },
      weather: { weather, remainingSecs: 600 },
    },
  })
  await waitForWorld(page)
}

/** Mean brightness, 0 to 255, of a strip of sky below the HUD's top edge. */
const skyBrightness = async (page: Page): Promise<number> => {
  const size = page.viewportSize()!
  const png = await page.screenshot({ clip: { x: 0, y: Math.floor(size.height * 0.2), width: size.width, height: Math.floor(size.height * 0.2) } })
  return page.evaluate(async (base64) => {
    const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))
    const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!
    context.drawImage(image, 0, 0)
    const { data } = context.getImageData(0, 0, image.width, image.height)
    let sum = 0
    for (let index = 0; index < data.length; index += 4) sum += data[index]! + data[index + 1]! + data[index + 2]!
    return sum / (data.length / 4) / 3
  }, png.toString('base64'))
}

const brightnessOfWeather = async (page: Page): Promise<number> =>
  (await callQa<{ readonly weatherBrightness: number }>(page, 'render.snapshotLighting')).weatherBrightness

for (const [time, ticks] of Object.entries(TIMES)) {
  for (const weather of WEATHERS) {
    test(`t2/M-08 ${weather} at ${time}: light, particles, lightning and sound`, { tag: '@catalog:t2/M-08' }, async ({ page }) => {
      await openSky(page, ticks, weather)
      const canvas = page.locator('canvas[data-weather]')
      await expect(canvas).toHaveAttribute('data-weather', weather)
      await expect(canvas).toHaveAttribute('data-weather-audio-mode', weather)
      await expect(canvas).toHaveAttribute('data-weather-particles', weather === 'clear' ? /^0$/ : /^[1-9]\d*$/)
      if (weather === 'clear') expect(await brightnessOfWeather(page)).toBe(1)
      else expect(await brightnessOfWeather(page)).toBeLessThan(1)
      if (weather === 'thunder') await expect(canvas).toHaveAttribute('data-weather-lightning', 'true', { timeout: 60_000 })
      else await expect(canvas).toHaveAttribute('data-weather-lightning', 'false')
    })
  }
}

test('t2/M-08 what is heard, and the sky in thunder', { tag: '@catalog:t2/M-08' }, () => {
  test.skip(true, 'not checked: only the sound mode the game planned is read, so a sound that fails to load or play is not seen; the brightness of a thunder sky, and of a rain sky at other hours than noon, is not judged')
})

test('t2/M-08 the sky follows the time of day and dims in rain', { tag: '@catalog:t2/M-08' }, async ({ page }) => {
  const seen: Record<string, number> = {}
  for (const [time, ticks] of Object.entries(TIMES)) {
    await openSky(page, ticks, 'clear')
    seen[time] = await skyBrightness(page)
  }
  expect(seen['noon'], JSON.stringify(seen)).toBeGreaterThan(seen['night']! + 30)
  for (const time of ['morning', 'evening']) {
    expect(seen[time], JSON.stringify(seen)).toBeLessThan(seen['noon']!)
    expect(seen[time], JSON.stringify(seen)).toBeGreaterThanOrEqual(seen['night']!)
  }
  await openSky(page, TIMES.noon, 'rain')
  expect(await skyBrightness(page), JSON.stringify(seen)).toBeLessThan(seen['noon']!)
})

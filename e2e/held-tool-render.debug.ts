import { expect, test, type Page } from '@playwright/test'
import { clearDatabase } from './helpers/database'
import { startGameSession } from './helpers/session'
import { waitForSimulationProgress } from './helpers/simulation-wait'

const CAPTURES = 5
const MAX_DIFFERENT_PIXEL_RATIO = 0.001

const dispatch = async (page: Page, operation: string, input: unknown): Promise<void> => {
  const tag = await page.evaluate(async (args) => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as { dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ _tag: string }> }
    return (await qa.dispatch('screens.debug', args.operation, args.input))._tag
  }, { operation, input })
  expect(tag).toBe('Success')
}

const readFrames = async (page: Page): Promise<number> => Number(await page.locator('body').getAttribute('data-frames'))

const captureStable = async (page: Page): Promise<Buffer> => {
  // The view is refreshed after a frame and drawn by the next one.
  const before = await readFrames(page)
  await waitForSimulationProgress(page, async () => {
    const frames = await readFrames(page)
    return { frames, value: frames }
  }, (frames) => frames > before + 1, { description: 'a frame drawing the current tool' })
  await dispatch(page, 'freeze', null)
  const first = await page.screenshot({ scale: 'css' })
  for (let capture = 1; capture < CAPTURES; capture += 1) {
    const ratio = await page.evaluate(async ([expected, actual]) => {
      const decode = async (base64: string): Promise<ImageData> => {
        const picture = new Image()
        picture.src = `data:image/png;base64,${base64}`
        await picture.decode()
        const context = new OffscreenCanvas(picture.width, picture.height).getContext('2d')
        if (context === null) throw new Error('Cannot inspect screenshot')
        context.drawImage(picture, 0, 0)
        return context.getImageData(0, 0, picture.width, picture.height)
      }
      const [left, right] = [await decode(expected!), await decode(actual!)]
      if (left.width !== right.width || left.height !== right.height) return 1
      let different = 0
      for (let offset = 0; offset < left.data.length; offset += 4) {
        if ([0, 1, 2, 3].some((channel) => left.data[offset + channel] !== right.data[offset + channel])) different += 1
      }
      return different / (left.width * left.height)
    }, [first.toString('base64'), (await page.screenshot({ scale: 'css' })).toString('base64')])
    expect(ratio).toBeLessThanOrEqual(MAX_DIFFERENT_PIXEL_RATIO)
  }
  await dispatch(page, 'unfreeze', null)
  return first
}

// Hand colours as they reach the screen, after the renderer's sRGB output conversion.
const COMPASS_NEEDLE = { min: [200, 0, 0], max: [255, 140, 140] }
const CLOCK_HAND = { min: [220, 180, 0], max: [255, 235, 120] }

// The tool quad covers NDC x 0.08..0.92 and y -0.95..-0.11, so the dial is an ellipse centred at
// (0.75 width, 0.765 height). Counting stays well inside it, away from the world behind.
const countDialPixels = (page: Page, screenshot: Buffer, colour: typeof COMPASS_NEEDLE): Promise<{ left: number; right: number }> =>
  page.evaluate(async ({ base64, min, max }) => {
    const picture = new Image()
    picture.src = `data:image/png;base64,${base64}`
    await picture.decode()
    const context = new OffscreenCanvas(picture.width, picture.height).getContext('2d')
    if (context === null) throw new Error('Cannot inspect screenshot')
    context.drawImage(picture, 0, 0)
    const radiusX = Math.round(picture.width * 0.15)
    const radiusY = Math.round(picture.height * 0.15)
    const { data, width } = context.getImageData(Math.round(picture.width * 0.75) - radiusX, Math.round(picture.height * 0.765) - radiusY, radiusX * 2, radiusY * 2)
    const counts = { left: 0, right: 0 }
    for (let offset = 0; offset < data.length; offset += 4) {
      const x = (offset / 4) % width
      const y = Math.floor(offset / 4 / width)
      if (Math.hypot((x - radiusX) / radiusX, (y - radiusY) / radiusY) > 1) continue
      if ([0, 1, 2].every((channel) => data[offset + channel]! >= min[channel]! && data[offset + channel]! <= max[channel]!)) counts[x < radiusX ? 'left' : 'right'] += 1
    }
    return counts
  }, { base64: screenshot.toString('base64'), ...colour })

test('held compass and clock are drawn and hold still while frozen', async ({ page }) => {
  await clearDatabase(page)
  await startGameSession(page, 'held-tool-render')
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await dispatch(page, 'give', { item: 'compass', count: 1 })
  await dispatch(page, 'give', { item: 'clock', count: 1 })
  const screen = page.locator('[data-screen="S32"]')
  await expect(screen).toHaveAttribute('data-screen-state', 'compass')
  await captureStable(page)

  // East of the world spawn and facing north leaves it on the player's left.
  await page.evaluate(async () => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as {
      dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ _tag: string; value?: unknown }>
    }
    const snapshot = await qa.dispatch('gameplay', 'snapshot', null)
    const { x, z } = (snapshot.value as { pose: { feetPosition: { x: number; z: number } } }).pose.feetPosition
    await qa.dispatch('world', 'travel', { x: Math.floor(x) + 2, z: Math.floor(z) })
  })
  // The travel drops the player from above the ground; capture only once they have landed.
  await waitForSimulationProgress(
    page,
    async () => ({
      frames: await readFrames(page),
      value: {
        left: await page.getByRole('img', { name: '初期地点は左' }).count(),
        grounded: await page.evaluate(async () => {
          const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as {
            dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ value?: unknown }>
          }
          return ((await qa.dispatch('gameplay', 'snapshot', null)).value as { fall: { grounded: boolean } }).fall.grounded
        }),
      },
    }),
    ({ left, grounded }) => left === 1 && grounded,
    { description: 'landed with the world spawn on the left of the player' },
  )
  const needle = await countDialPixels(page, await captureStable(page), COMPASS_NEEDLE)
  expect(needle.left).toBeGreaterThan(100)
  expect(needle.right).toBe(0)

  await page.keyboard.press('Digit2')
  await expect(screen).toHaveAttribute('data-screen-state', 'clock')
  const hand = await countDialPixels(page, await captureStable(page), CLOCK_HAND)
  expect(hand.left + hand.right).toBeGreaterThan(100)
})

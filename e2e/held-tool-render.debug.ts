import { expect, test, type Page } from '@playwright/test'
import { clearDatabase } from './helpers/database'
import { startGameSession } from './helpers/session'

const CAPTURES = 5
const MAX_DIFFERENT_PIXEL_RATIO = 0.001

const dispatch = async (page: Page, operation: string, input: unknown): Promise<void> => {
  const tag = await page.evaluate(async (args) => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as { dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ _tag: string }> }
    return (await qa.dispatch('screens.debug', args.operation, args.input))._tag
  }, { operation, input })
  expect(tag).toBe('Success')
}

const captureStable = async (page: Page): Promise<Buffer> => {
  await dispatch(page, 'freeze', null)
  const first = await page.screenshot()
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
    }, [first.toString('base64'), (await page.screenshot()).toString('base64')])
    expect(ratio).toBeLessThanOrEqual(MAX_DIFFERENT_PIXEL_RATIO)
  }
  await dispatch(page, 'unfreeze', null)
  return first
}

// The tool quad covers NDC x 0.08..0.92 and y -0.95..-0.11, so the dial is centred at
// (0.75 width, 0.765 height). The band holds only the needle row of that dial.
const countRedNeedlePixels = (page: Page, screenshot: Buffer): Promise<{ left: number; right: number }> =>
  page.evaluate(async (base64) => {
    const picture = new Image()
    picture.src = `data:image/png;base64,${base64}`
    await picture.decode()
    const context = new OffscreenCanvas(picture.width, picture.height).getContext('2d')
    if (context === null) throw new Error('Cannot inspect screenshot')
    context.drawImage(picture, 0, 0)
    const centerX = Math.round(picture.width * 0.75)
    const centerY = Math.round(picture.height * 0.765)
    const reach = 200
    const band = 8
    const { data, width } = context.getImageData(centerX - reach, centerY - band, reach * 2, band * 2)
    const counts = { left: 0, right: 0 }
    for (let offset = 0; offset < data.length; offset += 4) {
      const [red, green, blue] = [data[offset]!, data[offset + 1]!, data[offset + 2]!]
      if (red > 150 && green < red * 0.6 && blue < red * 0.6) counts[(offset / 4) % width < reach ? 'left' : 'right'] += 1
    }
    return counts
  }, screenshot.toString('base64'))

test('held compass and clock are drawn and hold still while frozen', async ({ page }) => {
  await clearDatabase(page)
  await startGameSession(page, 'held-tool-render')
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await dispatch(page, 'give', { item: 'compass', count: 1 })
  await dispatch(page, 'give', { item: 'clock', count: 1 })
  const screen = page.locator('[data-screen="S32"]')
  await expect(screen).toHaveAttribute('data-screen-state', 'compass')
  await captureStable(page)

  // Strafing right leaves the world spawn on the player's left.
  await page.keyboard.down('KeyD')
  await expect(page.getByRole('img', { name: '初期地点は左' })).toBeAttached()
  await page.keyboard.up('KeyD')
  const framesAtRelease = Number(await page.locator('body').getAttribute('data-frames'))
  await expect.poll(async () => Number(await page.locator('body').getAttribute('data-frames'))).toBeGreaterThan(framesAtRelease + 10)
  const needle = await countRedNeedlePixels(page, await captureStable(page))
  expect(needle.left).toBeGreaterThan(100)
  expect(needle.right).toBe(0)

  await page.keyboard.press('Digit2')
  await expect(screen).toHaveAttribute('data-screen-state', 'clock')
  await captureStable(page)
})

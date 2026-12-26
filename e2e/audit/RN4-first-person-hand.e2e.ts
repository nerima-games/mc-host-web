import { expect, test, type Page } from '@playwright/test'
import { PNG } from 'pngjs'

import { E2E_DEBUG_BASE_URL } from '../../playwright.config'
import { callQa } from '../helpers/qa'
import { startGameSession } from '../helpers/session'
import { recordStateChanges, setBlock, stateChangesOf, travel } from '../helpers/world'

// The part of the 1280x720 canvas where the hand holds an item.
const HAND = { x: 820, y: 340, width: 180, height: 220 }
const CHANNEL_CHANGE = 24

const worldDebug = (page: Page, operation: 'give' | 'setTime', input: unknown): Promise<void> =>
  page.evaluate(async ([name, value]) => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as {
      readonly dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ _tag: string; error?: unknown }>
    }
    const result = await qa.dispatch('world.debug', name, value)
    if (result._tag !== 'Success') throw new Error(`${name} failed: ${JSON.stringify(result)}`)
  }, [operation, input] as const)

const changedPixels = (before: Buffer, after: Buffer): number => {
  const first = PNG.sync.read(before).data
  const second = PNG.sync.read(after).data
  let changed = 0
  for (let offset = 0; offset < first.length; offset += 4) {
    if ([0, 1, 2].some((channel) => Math.abs(first[offset + channel]! - second[offset + channel]!) > CHANNEL_CHANGE)) changed += 1
  }
  return changed
}

test('an empty hand draws the first-person arm', async ({ page }) => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

  const canvas = page.locator('#game-canvas')
  await expect(canvas).toHaveAttribute('data-first-person-hand', 'arm')
  await page.keyboard.press('F5')
  await expect(canvas).toHaveAttribute('data-first-person-hand', 'hidden')
})

test.describe('with items in the hotbar', () => {
  test.use({ baseURL: E2E_DEBUG_BASE_URL })

  test('the hand draws another object for each kind of held item', { tag: '@audit:RN4/first-person-hand' }, async ({ page }, testInfo) => {
    await startGameSession(page, `hand-${crypto.randomUUID()}`)
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
    await expect(page.locator('#loading-root [data-mx-ui="S04"]')).toBeHidden()
    const { pose } = await callQa<{ readonly pose: { readonly feetPosition: { readonly x: number; readonly z: number } } }>(page, 'gameplay.snapshot')
    const x = Math.floor(pose.feetPosition.x / 16) * 16 + 8
    const z = Math.floor(pose.feetPosition.z / 16) * 16 + 8
    await setBlock(page, { block: 'stone', x, y: 200, z })
    // Only the sky is behind the hand, so a changed pixel is a changed hand.
    await travel(page, { x, z, pose: { y: 201, yawRadians: 0, pitchRadians: 1.45 } })
    await worldDebug(page, 'setTime', 12_000)
    for (const item of ['stone', 'iron_sword', 'bread', 'iron_pickaxe']) await worldDebug(page, 'give', { item, count: 1 })

    const canvas = page.locator('#game-canvas')
    await expect(canvas).toHaveAttribute('data-first-person-hand', 'block')
    const drawn: Array<readonly [string, Buffer]> = []
    for (const [key, kind] of [['Digit9', 'arm'], ['Digit1', 'block'], ['Digit2', 'weapon'], ['Digit3', 'food'], ['Digit4', 'tool']] as const) {
      await page.keyboard.press(key)
      await expect(canvas).toHaveAttribute('data-first-person-hand', kind)
      const image = await page.screenshot({ clip: HAND, scale: 'css' })
      await testInfo.attach(kind, { body: image, contentType: 'image/png' })
      drawn.push([kind, image])
    }

    for (const [index, [kind, image]] of drawn.entries()) {
      for (const [earlierKind, earlierImage] of drawn.slice(0, index)) {
        expect(changedPixels(earlierImage, image), `${earlierKind} and ${kind} look different`).toBeGreaterThan(1_000)
      }
    }

    recordStateChanges(testInfo, await stateChangesOf(page))
  })
})

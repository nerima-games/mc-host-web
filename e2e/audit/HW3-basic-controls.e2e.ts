import { expect, type Page } from '@playwright/test'

import { test } from '../catalog/cases/measured'
import { callQa, callQaWithFrames } from '../helpers/qa'
import { autoStartSessions, refusePointerLock, startGameSession } from '../helpers/session'
import { waitForSimulationProgress } from '../helpers/simulation-wait'

type Snapshot = {
  readonly inventory: { readonly slots: ReadonlyArray<{ readonly item: string; readonly count: number } | null> }
  readonly pose: { readonly feetPosition: { readonly y: number }; readonly yawRadians: number; readonly pitchRadians: number }
  readonly fall: { readonly grounded: boolean }
  readonly environmentalContact: { readonly simulationElapsedSecs: number }
}

const selectedSlot = (page: Page): Promise<number> =>
  page.locator('#hud-root [data-mx-ui="hotbar"] [data-mx-ui="slot"]')
    .evaluateAll((slots) => slots.findIndex((slot) => slot.hasAttribute('data-selected')))

const grantPointerLock = (page: Page): Promise<void> => page.evaluate(() => {
  const canvas = document.querySelector<HTMLCanvasElement>('#game-canvas')!
  Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => canvas })
  document.dispatchEvent(new Event('pointerlockchange'))
})

test('Q, F5, a double jump, and a middle click each change the running game', { tag: '@audit:HW3/basic-controls' }, async ({ page }) => {
  await page.clock.install()
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  const canvas = page.locator('#game-canvas')
  const held = async () => (await callQa<Snapshot>(page, 'gameplay.snapshot')).inventory.slots[0]?.count ?? 0

  await callQa(page, 'gameplay.seedCreativePlacementEncounter')
  await canvas.click()
  expect(await held()).toBe(2)
  await page.keyboard.press('KeyQ')
  await expect.poll(held).toBe(1)

  await expect(canvas).toHaveAttribute('data-perspective', 'first')
  await page.keyboard.press('F5')
  await expect(canvas).toHaveAttribute('data-perspective', 'third-back')

  await autoStartSessions(page)
  // Headless Chromium moves a really locked pointer by itself, which turns the view away from the block the
  // middle click aims at. The lock this test needs is the one grantPointerLock fakes.
  await refusePointerLock(page)
  await page.goto('/?session=basic-controls&create=1&name=basic-controls&mode=creative')
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await callQa(page, 'gameplay.seedSmokeGroundingEncounter')
  const read = () => callQaWithFrames<Snapshot>(page, 'gameplay.snapshot')
  const waitFor = (description: string, predicate: (current: Snapshot) => boolean) =>
    waitForSimulationProgress(page, read, predicate, { description })
  const afterSimulatedSecond = async (description: string): Promise<Snapshot> => {
    const start = (await read()).value.environmentalContact.simulationElapsedSecs
    return waitFor(description, (current) => current.environmentalContact.simulationElapsedSecs - start >= 1)
  }
  await waitFor('player touches the terrain', (current) => current.fall.grounded)
  await canvas.click()
  await afterSimulatedSecond('let the player settle after the click')
  const ground = (await waitFor('player settles onto flat terrain', (current) => current.fall.grounded)).pose.feetPosition.y

  // The second press must land within seven simulation ticks of the first, so the
  // gesture is driven on a paused clock, two ticks per key state.
  await expect(async () => {
    await page.keyboard.up('Space')
    await waitFor('player is back on the ground', (current) => current.fall.grounded)
    await page.clock.pauseAt(await page.evaluate(() => Date.now()) + 1_000)
    await page.clock.runFor(100)
    await page.keyboard.down('Space')
    await page.clock.runFor(100)
    await page.keyboard.up('Space')
    await page.clock.runFor(100)
    await page.keyboard.down('Space')
    await page.clock.runFor(100)
    await page.clock.resume()
    const climbed = await afterSimulatedSecond('climb after the double jump')
    expect(climbed.pose.feetPosition.y).toBeGreaterThan(ground + 2)
  }).toPass({ intervals: [500], timeout: 30_000 })
  await page.keyboard.up('Space')

  await callQa(page, 'gameplay.seedCreativePlacementEncounter')
  await page.keyboard.press('Digit2')
  await expect.poll(() => selectedSlot(page)).toBe(1)
  await grantPointerLock(page)
  const aimed = await callQaWithFrames<Snapshot>(page, 'gameplay.snapshot', null, (await read()).frames)
  expect(aimed.value.pose).toMatchObject({ yawRadians: 0, pitchRadians: 0 })
  await page.mouse.down({ button: 'middle' })
  await page.mouse.up({ button: 'middle' })
  await expect.poll(() => selectedSlot(page)).toBe(0)
})

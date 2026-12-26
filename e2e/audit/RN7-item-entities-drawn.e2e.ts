import { expect, test, type Page } from '@playwright/test'

import { E2E_DEBUG_BASE_URL } from '../../playwright.config'
import { changedPixels, give, lookOnStage, NOON, readPixels, setTime, spawnAhead, standOnStage, startStage } from '../helpers/entity-stage'
import { untilStill } from '../helpers/entities'
import { callQa } from '../helpers/qa'
import { refusePointerLock } from '../helpers/session'
import { recordStateChanges, stateChangesOf } from '../helpers/world'

type Snapshot = {
  readonly inventory: { readonly slots: ReadonlyArray<{ readonly item: string } | null> }
  readonly renderedEntities: ReadonlyArray<{ readonly kind: string; readonly itemId?: string; readonly feetPosition: unknown }>
}

const DISTANCE = 2
const TARGET = { distance: DISTANCE, height: 0.2 }
// An item thrown along this view comes to rest at DISTANCE.
const THROW_TARGET = { distance: DISTANCE, height: 0.82 }
const CENTRE = { x: 610, y: 330, width: 60, height: 60 }
const DRAWN_PIXELS = 200

test.use({ baseURL: E2E_DEBUG_BASE_URL })

const centre = (page: Page): Promise<ReadonlyArray<number>> => readPixels(page, CENTRE)

const drop = async (page: Page): Promise<Snapshot['renderedEntities'][number] | undefined> =>
  (await callQa<Snapshot>(page, 'gameplay.snapshot')).renderedEntities.find(({ itemId }) => itemId === 'diamond')

const throwDiamond = async (page: Page): Promise<void> => {
  await give(page, 'diamond')
  const { inventory } = await callQa<Snapshot>(page, 'gameplay.snapshot')
  const slot = inventory.slots.findIndex((stack) => stack?.item === 'diamond')
  expect(slot).toBeGreaterThanOrEqual(0)
  expect(slot).toBeLessThan(9)
  await page.locator('#game-canvas').focus()
  await page.keyboard.press(`Digit${String(slot + 1)}`)
  await page.keyboard.press('KeyQ')
  await expect.poll(async () => await drop(page) !== undefined).toBe(true)
  await untilStill(page, async () => (await drop(page))?.feetPosition)
}

test('a dropped item, an arrow and an eye of ender are drawn differently, and the item moves in place', { tag: '@audit:RN7/item-entities' }, async ({ page }, testInfo) => {
  await refusePointerLock(page)
  const chunk = await startStage(page)
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-item-icon-atlas', 'loaded')
  await setTime(page, NOON)

  // Every lane has the same floor in the same place on screen, so only the entity differs.
  const cellOf = (lane: number): { readonly x: number; readonly z: number } => ({ x: chunk.x + lane, z: chunk.z + 11 })
  const drawnIn = async (lane: number, place: () => Promise<void>): Promise<ReadonlyArray<number>> => {
    await standOnStage(page, cellOf(lane), DISTANCE + 2, TARGET)
    const floor = await centre(page)
    await place()
    await expect.poll(async () => changedPixels(floor, await centre(page))).toBeGreaterThan(DRAWN_PIXELS)
    return centre(page)
  }

  const arrow = await drawnIn(2, () => spawnAhead(page, 'arrow', DISTANCE))
  const eye = await drawnIn(7, () => spawnAhead(page, 'eye_of_ender', DISTANCE))
  const item = await drawnIn(12, async () => {
    await lookOnStage(page, cellOf(12), THROW_TARGET)
    await throwDiamond(page)
    await lookOnStage(page, cellOf(12), TARGET)
  })
  expect(changedPixels(arrow, eye)).toBeGreaterThan(DRAWN_PIXELS)
  expect(changedPixels(eye, item)).toBeGreaterThan(DRAWN_PIXELS)
  expect(changedPixels(item, arrow)).toBeGreaterThan(DRAWN_PIXELS)

  const resting = (await drop(page))?.feetPosition
  await expect.poll(async () => changedPixels(item, await centre(page))).toBeGreaterThan(DRAWN_PIXELS)
  expect((await drop(page))?.feetPosition).toEqual(resting)

  recordStateChanges(testInfo, await stateChangesOf(page))
})

import { expect, test, type Page } from '@playwright/test'

import { E2E_DEBUG_BASE_URL } from '../../playwright.config'
import { meanBrightness, MIDNIGHT, NOON, readPixels, setTime, spawnAhead, STAGE_Y, standOnStage, startStage } from '../helpers/entity-stage'
import { recordStateChanges, setBlock, stateChangesOf } from '../helpers/world'

const DISTANCE = 3
// The middle of the TNT model, which is a 0.8-block cube.
const TARGET = { distance: DISTANCE, height: 0.4 }
// Inside the model and clear of the crosshair at (640, 360).
const BODY = { x: 660, y: 345, width: 30, height: 30 }
// Full light against the base light alone is a ratio of about 1.4 on the screen.
const LIT_RATIO = 1.2

test.use({ baseURL: E2E_DEBUG_BASE_URL })

const bodyBrightness = async (page: Page): Promise<number> => meanBrightness(await readPixels(page, BODY))

test('daylight and a nearby lamp brighten an entity that night darkens', { tag: '@audit:RN3/entity-lighting' }, async ({ page }, testInfo) => {
  const chunk = await startStage(page)
  const cell = { x: chunk.x + 8, z: chunk.z + 11 }
  await setTime(page, NOON)
  await standOnStage(page, cell, DISTANCE + 1, TARGET)
  const empty = await bodyBrightness(page)
  await spawnAhead(page, 'tnt', DISTANCE)
  await expect.poll(async () => Math.abs(await bodyBrightness(page) - empty)).toBeGreaterThan(10)
  const noon = await bodyBrightness(page)

  await setTime(page, MIDNIGHT)
  await expect.poll(async () => noon / await bodyBrightness(page)).toBeGreaterThan(LIT_RATIO)
  const midnight = await bodyBrightness(page)

  await setBlock(page, { block: 'glowstone', x: cell.x + 1, y: STAGE_Y + 1, z: cell.z - DISTANCE })
  await expect.poll(async () => await bodyBrightness(page) / midnight).toBeGreaterThan(LIT_RATIO)

  recordStateChanges(testInfo, await stateChangesOf(page))
})

import { expect, type Page } from '@playwright/test'
import { blockIdOf } from '@nerima-games/mc-kernel'
import { CROP_REGISTRY, CROP_TYPES } from '@nerima-games/mc-sim'
import { Option, Result } from 'effect'

import { autopilotObservation, countOf } from '../../drivers/exec/observation.ts'
import { ensurePointerLock, lookAtPoint } from '../../drivers/navigate.ts'
import { callQa } from '../../helpers/qa'
import { test } from '../cases/measured.ts'
import { openSave } from './save-fixture'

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

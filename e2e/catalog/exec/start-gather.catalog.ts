import { test, type Page } from '@playwright/test'

import { lockPointer } from '../../drivers/input'
import { callQa } from '../../helpers/qa'
import { startGameSession } from '../../helpers/session'
import { waitForWorld } from './sky-scene'

type Cell = { readonly x: number; readonly y: number; readonly z: number }
type Snapshot = {
  readonly pose: { readonly feetPosition: Cell; readonly yawRadians: number; readonly pitchRadians: number }
  readonly target: Record<string, unknown>
  readonly environmentalContact: Record<string, unknown>
  readonly fall: Record<string, unknown>
  readonly vitals: { readonly healthPoints: number }
  readonly inventory: { readonly slots: ReadonlyArray<null | undefined | { readonly item: string; readonly count: number }> }
  readonly entities: ReadonlyArray<{ readonly kind?: string; readonly item?: string; readonly feetPosition: Cell }>
}
const at = ({ x, y, z }: Cell): string => [x, y, z].map((value) => value.toFixed(1)).join(',')
const note = async (page: Page, label: string): Promise<void> => {
  const now = await callQa<Snapshot>(page, 'gameplay.snapshot')
  console.log(`GATHER ${label} ${JSON.stringify({
    feet: at(now.pose.feetPosition), pitch: now.pose.pitchRadians.toFixed(2), yaw: now.pose.yawRadians.toFixed(2),
    target: now.target, contact: now.environmentalContact, fall: now.fall, health: now.vitals.healthPoints,
    carried: now.inventory.slots.flatMap((slot) => slot ? [`${slot.item} ${String(slot.count)}`] : []),
    lying: now.entities.flatMap(({ item, feetPosition }) => item === undefined ? [] : [`${item} at ${at(feetPosition)}`]),
  })}`)
}
const dig = async (page: Page, label: string): Promise<void> => {
  await note(page, `${label} before`)
  await page.mouse.down()
  for (let part = 1; part <= 10; part += 1) {
    await page.waitForTimeout(3_000)
    await note(page, `${label} held ${String(part * 3)} s`)
  }
  await page.mouse.up()
  await page.waitForTimeout(1_000)
  await note(page, `${label} after`)
}

const SEED = process.env['S16_SEED'] ?? '1'
test(`gathering at the start of s16-${SEED}`, async ({ page }, testInfo) => {
  test.setTimeout(240_000)
  await startGameSession(page, `s16-${SEED}`)
  await waitForWorld(page)
  await lockPointer(page)
  await note(page, 'start')
  await testInfo.attach('start', { body: await page.screenshot(), contentType: 'image/png' })
  await page.mouse.move(640, 0, { steps: 8 })
  await page.mouse.move(640, 720, { steps: 8 })
  await dig(page, 'as the test does')
  await testInfo.attach('as-the-test-does', { body: await page.screenshot(), contentType: 'image/png' })
  await page.mouse.move(640, 0, { steps: 8 })
  await page.mouse.move(640, 1_500, { steps: 16 })
  await dig(page, 'straight down')
  await testInfo.attach('straight-down', { body: await page.screenshot(), contentType: 'image/png' })
})

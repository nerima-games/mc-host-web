import { expect, test, type Page } from '@playwright/test'
import { blockIdOf, type BlockType } from '@nerima-games/mc-kernel'
import { Option } from 'effect'

import { lockPointer } from '../../drivers/input'
import { callQa } from '../../helpers/qa'
import { openScene } from './save-fixture'

type Snapshot = {
  readonly target: { readonly block: number | null }
  readonly environmentalContact: { readonly simulationElapsedSecs: number }
  readonly inventory: { readonly slots: ReadonlyArray<null | undefined | { readonly item: string; readonly count: number }> }
  readonly entities: ReadonlyArray<{ readonly item?: string }>
}
const read = (page: Page): Promise<Snapshot> => callQa<Snapshot>(page, 'gameplay.snapshot')
const later = async (page: Page, secs: number): Promise<Snapshot> => {
  const start = (await read(page)).environmentalContact.simulationElapsedSecs
  await expect.poll(async () => (await read(page)).environmentalContact.simulationElapsedSecs).toBeGreaterThanOrEqual(start + secs)
  return read(page)
}
const said = ({ target, inventory, entities }: Snapshot): string => JSON.stringify({
  target: target.block,
  carried: inventory.slots.flatMap((slot) => slot ? [`${slot.item} ${String(slot.count)}`] : []),
  lying: entities.flatMap(({ item }) => item === undefined ? [] : [item]),
})

for (const block of ['sugar_cane', 'poppy', 'stone'] as const satisfies ReadonlyArray<BlockType>) {
  test(`relock ${block}`, async ({ page }) => {
    await openScene(page, 'F01', { slots: [{ item: 'stick' }] })
    await lockPointer(page)
    await later(page, 0.5)
    const id = Option.getOrThrow(blockIdOf(block))
    await callQa(page, 'gameplay.setPose', id)
    await page.keyboard.press('KeyE')
    await expect(page.locator('#inventory-root')).toBeVisible()
    await page.keyboard.press('KeyE')
    await expect(page.locator('#inventory-root')).toBeHidden()
    const waited = await later(page, 1)
    const locked = await page.evaluate(() => document.pointerLockElement !== null)
    console.log(`RELOCK ${block} id ${String(id)} without a click: locked ${String(locked)} ${said(waited)}`)
    expect(waited.target.block, 'the block stays until the click').toBe(id)
    await lockPointer(page)
    console.log(`RELOCK ${block} id ${String(id)} after the click that locks the pointer: ${said(await later(page, 1.5))}`)
  })
}

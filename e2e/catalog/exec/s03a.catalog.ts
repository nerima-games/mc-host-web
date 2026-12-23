import { expect, type Page } from '@playwright/test'
import { ITEM_TYPES, maxStackCountForItem } from '@nerima-games/mc-kernel'

import { STORAGE_NAMESPACE } from '../../../apps/web/storage-namespace'
import { callQa } from '../../helpers/qa'
import { test } from '../cases/measured.ts'
import { openSave, waitForWorld } from './save-fixture'

type Slot = { readonly item: string; readonly count: number } | null | undefined

const firstSlot = async (page: Page): Promise<Slot> =>
  (await callQa<{ readonly inventory: { readonly slots: ReadonlyArray<Slot> } }>(page, 'gameplay.snapshot')).inventory.slots[0]

const icon = (page: Page) => page.locator('#hud-root [data-mx-ui="hotbar"] [data-mx-ui="slot"]').first().locator('[data-mx-ui="slot-icon"] img')

/** Empties the save while the game runs, so that only what the game writes afterwards can be loaded. */
const clearSaves = (page: Page): Promise<void> => page.evaluate((databaseName) => new Promise<void>((resolve, reject) => {
  const open = indexedDB.open(databaseName)
  open.addEventListener('error', () => reject(open.error), { once: true })
  open.addEventListener('success', () => {
    const database = open.result
    const transaction = database.transaction('saves', 'readwrite')
    transaction.objectStore('saves').clear()
    transaction.addEventListener('complete', () => { database.close(); resolve() }, { once: true })
    transaction.addEventListener('abort', () => reject(transaction.error), { once: true })
  }, { once: true })
}), STORAGE_NAMESPACE)

const tag = '@catalog:t2/G-02'

for (const item of ITEM_TYPES) {
  test(`t2/G-02 held and reloaded: ${item}`, { tag }, async ({ page }) => {
    const full = { item, count: maxStackCountForItem(item) }
    await openSave(page, [full])
    expect(await firstSlot(page), 'loads the full stack').toMatchObject(full)
    // Soft, so that a missing icon still lets the reload be judged.
    await expect.soft(icon(page), 'shows an icon').toBeVisible({ timeout: 2_000 })
    await expect.soft(icon(page), 'shows an icon').toHaveAttribute('src', /.+/, { timeout: 2_000 })
    await expect.soft.poll(
      () => icon(page).evaluateAll((images) => images.some((image) => (image as HTMLImageElement).naturalWidth > 0)),
      { message: 'loads the icon picture', timeout: 2_000 },
    ).toBe(true)
    await clearSaves(page)
    await callQa(page, 'persistence.flush')
    await page.reload()
    await waitForWorld(page)
    expect(await firstSlot(page), 'keeps the stack across a reload').toMatchObject(full)
  })
}

// A skipped test keeps a case with no failing item at not-run: what is left has no judge yet.
test('t2/G-02 not covered', { tag }, () => {
  test.skip(true, 'not checked: how each item is obtained, that the icon is the right picture, that the stack limit is enforced, what a right click does, dropping and picking up, moving into a chest, multiplayer sync')
})

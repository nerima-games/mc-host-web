import { expect, type Page } from '@playwright/test'
import { ITEM_TYPES, maxStackCountForItem, type ItemType } from '@nerima-games/mc-kernel'

import type { SessionState } from '../../../apps/web/session-persistence'
import { STORAGE_NAMESPACE } from '../../../apps/web/storage-namespace'
import { savedWorld } from '../../../test/fixtures/catalog-save'
import { callQa } from '../../helpers/qa'
import { readFixture } from '../../helpers/open-fixture'
import { waitForSimulationProgress } from '../../helpers/simulation-wait'
import { test } from '../cases/measured.ts'
import { openScene } from './save-fixture'
import { openSave, waitForWorld } from './sky-scene'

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

const pickUp = async (page: Page, item: ItemType): Promise<void> => {
  const base = readFixture('F01')
  const { state } = savedWorld(base.records, base.sessionId)
  await openScene(page, 'F01', {
    slots: [],
    blocks: Array.from({ length: 225 }, (_, index) => ({
      dimension: 'overworld' as const,
      at: { x: 1 + index % 15, y: 199, z: 1 + Math.floor(index / 15) },
      block: 'stone' as const,
    })),
    state: {
      player: { feetPosition: { x: 8.5, y: 200, z: 8.5 }, yawRadians: 0, pitchRadians: 0 },
      time: { ...state.time, ticks: 12_000 },
      entities: {
        overworld: { entities: [{
          id: 'drop-0', kind: 'dropped_item', feetPosition: { x: 8.5, y: 200, z: 7.2 }, healthPoints: 1,
          behaviour: { _tag: 'DroppedItem', item, count: 1, durability: null, enchantments: [], elapsedSecs: 0 },
        }], nextSerial: 100 },
        nether: { entities: [], nextSerial: 0 },
        end: { entities: [], nextSerial: 0 },
      } as unknown as SessionState['entities'],
    },
  })
  await waitForWorld(page)
  type PickupSnapshot = {
    readonly environmentalContact: { readonly simulationElapsedSecs: number }
    readonly inventory: { readonly slots: ReadonlyArray<Slot> }
    readonly entities: ReadonlyArray<{ readonly kind: string }>
  }
  const snapshot = () => callQa<PickupSnapshot>(page, 'gameplay.snapshot')
  const until = (await snapshot()).environmentalContact.simulationElapsedSecs + 4
  const after = await waitForSimulationProgress(
    page,
    async () => ({ frames: Number(await page.locator('body').getAttribute('data-frames')), value: await snapshot() }),
    (value) => value.environmentalContact.simulationElapsedSecs >= until,
    { description: 'four simulated seconds after placing the dropped item', frameStallTimeoutMs: 20_000 },
  )
  expect(after.inventory.slots.flatMap((slot) => slot == null ? [] : [{ item: slot.item, count: slot.count }]), `${item} enters the empty inventory`).toEqual([{ item, count: 1 }])
  expect(after.entities.filter(({ kind }) => kind === 'dropped_item'), `${item} leaves the ground`).toEqual([])
}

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
    await pickUp(page, item)
  })
}

// A skipped test keeps a case with no failing item at not-run: what is left has no judge yet.
test('t2/G-02 not covered', { tag }, () => {
  test.skip(true, 'not checked: how each item is obtained, that the icon is the right picture, that the stack limit is enforced, what a right click does, dropping from the hotbar and picking up, multiplayer sync')
})

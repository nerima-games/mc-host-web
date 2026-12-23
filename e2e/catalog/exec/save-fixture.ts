import type { Page } from '@playwright/test'

import { STORAGE_NAMESPACE } from '../../../apps/web/storage-namespace'
import { CATALOG_SESSION_ID, catalogRecords, type CatalogSave, type SlotSpec } from '../../../test/fixtures/catalog-save'
import { clearDatabase } from '../../helpers/database'
import { readFixture } from '../../helpers/open-fixture'
import { autoStartSessions } from '../../helpers/session'

/**
 * Replaces the host's IndexedDB with a world carrying `slots` and opens it. Like
 * `openFixture`, it writes from outside the game, so no QA command runs.
 */
export const openSave = async (page: Page, slots: ReadonlyArray<SlotSpec>): Promise<CatalogSave['refused']> => {
  const { records, refused } = catalogRecords(readFixture('F01'), slots)
  await clearDatabase(page)
  await page.evaluate(({ databaseName, entries }) =>
    new Promise<void>((resolve, reject) => {
      // The layout mc-save's adapter creates; `e2e/helpers/open-fixture.ts` writes the same one.
      const open = indexedDB.open(databaseName, 2)
      open.addEventListener('upgradeneeded', () => {
        open.result.createObjectStore('saves', { keyPath: 'key' }).createIndex('by-insertion', 'seq')
      }, { once: true })
      open.addEventListener('error', () => reject(open.error), { once: true })
      open.addEventListener('success', () => {
        const database = open.result
        const transaction = database.transaction('saves', 'readwrite')
        for (const entry of entries) transaction.objectStore('saves').put(entry)
        transaction.addEventListener('complete', () => { database.close(); resolve() }, { once: true })
        transaction.addEventListener('abort', () => reject(transaction.error), { once: true })
      }, { once: true })
    }), { databaseName: STORAGE_NAMESPACE, entries: records })
  await autoStartSessions(page)
  await page.goto(`/?${new URLSearchParams({ session: CATALOG_SESSION_ID }).toString()}`)
  await page.waitForFunction(() =>
    document.body.getAttribute('data-mc-compose-route') === 'session'
    && Number(document.body.getAttribute('data-frames')) > 0)
  return refused
}

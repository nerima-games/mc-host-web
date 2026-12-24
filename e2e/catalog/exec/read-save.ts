import type { Page } from '@playwright/test'

import { STORAGE_NAMESPACE } from '../../../apps/web/storage-namespace'
import { CATALOG_SESSION_ID, savedWorld, type CatalogRecord, type SavedWorld } from '../../../test/fixtures/catalog-save'

export type { SavedWorld }

/** Two new revisions are needed: the first may come from a save that began before the call. */
const REVISIONS_AFTER_CALL = 2
const POLL_INTERVAL_MS = 500
const SAVE_WAIT_MS = 60_000

const readRecords = (page: Page): Promise<ReadonlyArray<CatalogRecord>> =>
  page.evaluate((databaseName) =>
    new Promise<ReadonlyArray<CatalogRecord>>((resolve, reject) => {
      const open = indexedDB.open(databaseName, 2)
      open.addEventListener('error', () => reject(open.error), { once: true })
      open.addEventListener('success', () => {
        const database = open.result
        const request = database.transaction('saves', 'readonly').objectStore('saves').getAll()
        request.addEventListener('success', () => { database.close(); resolve(request.result) }, { once: true })
        request.addEventListener('error', () => { database.close(); reject(request.error) }, { once: true })
      }, { once: true })
    }), STORAGE_NAMESPACE)

/**
 * The world the host has saved since this call: it waits for the host's own
 * saves (the autosave runs every 5 s) and runs no command in the game.
 */
export const readSave = async (page: Page, sessionId: string = CATALOG_SESSION_ID): Promise<SavedWorld> => {
  const deadline = Date.now() + SAVE_WAIT_MS
  let world = savedWorld(await readRecords(page), sessionId)
  let changes = 0
  while (changes < REVISIONS_AFTER_CALL) {
    if (Date.now() >= deadline) {
      throw new Error(`the host saved ${String(changes)} of ${String(REVISIONS_AFTER_CALL)} new revisions within ${String(SAVE_WAIT_MS)} ms`)
    }
    await page.waitForTimeout(POLL_INTERVAL_MS)
    const next = savedWorld(await readRecords(page), sessionId)
    if (next.revision !== world.revision) changes += 1
    world = next
  }
  return world
}

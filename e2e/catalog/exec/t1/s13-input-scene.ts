import type { Page } from '@playwright/test'

import { STORAGE_NAMESPACE } from '../../../../apps/web/storage-namespace'
import { STAGE_SESSION_ID, stageRecords, type Stage } from '../../../../test/fixtures/s13-input-save'
import { clearDatabase } from '../../../helpers/database'
import { readFixture } from '../../../helpers/open-fixture'
import { autoStartSessions } from '../../../helpers/session'

export type { Stage }

/** F03's levelled pad, holding what `stage` says; written outside the game, so no QA command runs. */
export const openStage = async (page: Page, stage: Stage): Promise<void> => {
  await clearDatabase(page)
  await page.evaluate(({ databaseName, records }) =>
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
        for (const record of records) transaction.objectStore('saves').put(record)
        transaction.addEventListener('complete', () => { database.close(); resolve() }, { once: true })
        transaction.addEventListener('abort', () => reject(transaction.error), { once: true })
      }, { once: true })
    }), {
    databaseName: STORAGE_NAMESPACE,
    records: stageRecords(readFixture('F03'), stage),
  })
  await autoStartSessions(page)
  await page.goto(`/?${new URLSearchParams({ session: STAGE_SESSION_ID }).toString()}`)
  await page.waitForFunction(() =>
    document.body.getAttribute('data-mc-compose-route') === 'session'
    && Number(document.body.getAttribute('data-frames')) > 0)
}

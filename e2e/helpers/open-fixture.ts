import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'

import type { Page } from '@playwright/test'

import { STORAGE_NAMESPACE } from '../../apps/web/storage-namespace'
import type { FixtureFile, FixtureId, FixtureManifest } from '../../test/fixtures/build'
import { clearDatabase } from './database'
import { autoStartSessions } from './session'

// The IndexedDB layout mc-save's adapter creates (store `saves` keyed by `key`, index
// `by-insertion` on `seq`, layout version 2). mc-save does not export these names.
const STORE_NAME = 'saves'
const INSERTION_INDEX_NAME = 'by-insertion'
const STORE_LAYOUT_VERSION = 2

const readFixtureText = (file: string): string =>
  readFileSync(new URL(`../fixtures/${file}`, import.meta.url), 'utf8')

const readManifest = (): FixtureManifest => JSON.parse(readFixtureText('manifest.json')) as FixtureManifest

/**
 * The saved world `id` as the records the host would have stored. Throws when the file
 * no longer matches the hash `manifest.json` recorded for it.
 */
export const readFixture = (id: FixtureId): FixtureFile => {
  const entry = readManifest().fixtures[id]
  const text = readFixtureText(entry.file)
  const actual = createHash('sha256').update(text).digest('hex')
  if (actual !== entry.sha256) {
    throw new Error(`fixture ${id} does not match manifest.json (expected ${entry.sha256}, found ${actual})`)
  }
  return JSON.parse(text) as FixtureFile
}

/**
 * Replaces the host's IndexedDB with fixture `id` and opens it. The records are written
 * from outside the game, before it loads, so no QA command runs and the page's
 * `stateChangingQaCommands` stays 0. Replace the body with the S03 "load from file"
 * operation once that screen exists.
 */
export const openFixture = async (page: Page, id: FixtureId): Promise<FixtureFile> => {
  const fixture = readFixture(id)
  await clearDatabase(page)
  await page.evaluate(({ databaseName, storeName, indexName, version, records }) =>
    new Promise<void>((resolve, reject) => {
      const open = indexedDB.open(databaseName, version)
      open.addEventListener('upgradeneeded', () => {
        const store = open.result.createObjectStore(storeName, { keyPath: 'key' })
        store.createIndex(indexName, 'seq')
      }, { once: true })
      open.addEventListener('error', () => reject(open.error), { once: true })
      open.addEventListener('success', () => {
        const database = open.result
        const transaction = database.transaction(storeName, 'readwrite')
        const store = transaction.objectStore(storeName)
        for (const record of records) store.put(record)
        transaction.addEventListener('complete', () => {
          database.close()
          resolve()
        }, { once: true })
        transaction.addEventListener('error', () => reject(transaction.error), { once: true })
        transaction.addEventListener('abort', () => reject(transaction.error), { once: true })
      }, { once: true })
    }), {
    databaseName: STORAGE_NAMESPACE,
    storeName: STORE_NAME,
    indexName: INSERTION_INDEX_NAME,
    version: STORE_LAYOUT_VERSION,
    records: fixture.records,
  })
  await autoStartSessions(page)
  await page.goto(`/?${new URLSearchParams({ session: fixture.sessionId }).toString()}`)
  await page.waitForFunction(() =>
    document.body.getAttribute('data-mc-compose-route') === 'session'
    && Number(document.body.getAttribute('data-frames')) > 0)
  return fixture
}

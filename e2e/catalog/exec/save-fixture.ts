import type { Page } from '@playwright/test'
import { StoragePort, SaveKey, type SaveEnvelope, type StorageService } from '@nerima-games/mc-save'
import { INVENTORY_SLOT_COUNT, itemStack, storageFromInventory } from '@nerima-games/mc-sim'
import { EnchantmentLevel, type ItemType } from '@nerima-games/mc-kernel'
import { encodeEnchantedItem, type EnchantmentId } from '@nerima-games/mx-gameplay'
import { Effect, Layer, Option, Result } from 'effect'

import { loadSession, saveSession } from '../../../apps/web/session-persistence'
import { STORAGE_NAMESPACE } from '../../../apps/web/storage-namespace'
import { clearDatabase } from '../../helpers/database'
import { readFixture } from '../../helpers/open-fixture'

export type SlotSpec = {
  readonly item: ItemType
  readonly count?: number
  readonly enchantments?: Partial<Record<EnchantmentId, number>>
}

type Entry = { readonly key: string; readonly seq: number; readonly envelope: SaveEnvelope }

const SESSION_ID = 'catalog'

const memoryStorage = (entries: Map<string, SaveEnvelope>): StorageService => ({
  get: (key) => Effect.succeed(Option.fromNullishOr(entries.get(key))),
  put: (key, envelope) => Effect.sync(() => { entries.set(key, envelope) }),
  remove: (key) => Effect.sync(() => { entries.delete(key) }),
  commitBatch: (mutations) => Effect.sync(() => {
    for (const mutation of mutations) {
      if (mutation._tag === 'Put') entries.set(mutation.key, mutation.envelope)
      else entries.delete(mutation.key)
    }
  }),
  readBatch: (keys) => Effect.sync(() => keys.map((key) => Option.fromNullishOr(entries.get(key)))),
  keys: Effect.sync(() => [...entries.keys()].map(SaveKey)),
})

/** Records of a survival world whose first inventory slots hold `slots`, written by the host's own save code. */
const recordsWith = (slots: ReadonlyArray<SlotSpec>): ReadonlyArray<Entry> => {
  const fixture = readFixture('F01')
  const source = new Map(fixture.records.map((record) => [record.key, record.envelope]))
  const head = Option.getOrThrow(Effect.runSync(
    loadSession(fixture.sessionId).pipe(Effect.provide(Layer.succeed(StoragePort, memoryStorage(source)))),
  ))
  const stacks = slots.map((slot) => Result.getOrThrow(itemStack(slot.item as never, slot.count ?? 1)))
  const storage = storageFromInventory({
    slots: Array.from({ length: INVENTORY_SLOT_COUNT }, (_, index) => stacks[index]),
  })
  const enchantedItems: Record<string, string> = {}
  slots.forEach((slot, index) => {
    const wanted = Object.entries(slot.enchantments ?? {}).filter(([, level]) => level > 0)
    if (wanted.length === 0) return
    const encoded = encodeEnchantedItem({
      item: slot.item,
      durability: storage.inventoryDurability[index] ?? null,
      enchantments: wanted.map(([id, level]) => ({ id: id as EnchantmentId, level: Result.getOrThrow(EnchantmentLevel.result(level)) })),
    })
    if (!encoded.ok) throw new Error(`cannot enchant ${slot.item}: ${JSON.stringify(encoded.issues)}`)
    enchantedItems[String(index)] = encoded.encoded
  })
  const written = new Map<string, SaveEnvelope>()
  Effect.runSync(saveSession({
    sessionId: SESSION_ID,
    revision: 'catalog-r1',
    metadata: head.metadata,
    state: {
      ...head.state,
      storage,
      workstations: { enchantmentSeed: 1, customNames: {}, enchantedItems, respawn: null },
    },
    chunks: [],
  }).pipe(Effect.provide(Layer.succeed(StoragePort, memoryStorage(written)))))
  return [...written].map(([key, envelope], seq) => ({ key, seq, envelope }))
}

/**
 * Replaces the host's IndexedDB with a world carrying `slots` and opens it. Like
 * `openFixture`, it writes from outside the game, so no QA command runs.
 */
export const openSave = async (page: Page, slots: ReadonlyArray<SlotSpec>): Promise<void> => {
  const records = recordsWith(slots)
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
  await page.goto(`/?${new URLSearchParams({ session: SESSION_ID }).toString()}`)
  await page.waitForFunction(() =>
    document.body.getAttribute('data-mc-compose-route') === 'session'
    && Number(document.body.getAttribute('data-frames')) > 0)
}

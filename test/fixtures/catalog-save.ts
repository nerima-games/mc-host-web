import { StoragePort, SaveKey, type SaveEnvelope, type StorageService } from '@nerima-games/mc-save'
import { INVENTORY_SLOT_COUNT, itemStack, storageFromInventory } from '@nerima-games/mc-sim'
import { EnchantmentLevel, type ItemType } from '@nerima-games/mc-kernel'
import { encodeEnchantedItem, type EnchantmentId } from '@nerima-games/mx-gameplay'
import { Effect, Layer, Option, Result } from 'effect'

import { loadSession, saveSession } from '../../apps/web/session-persistence'
import type { FixtureFile } from './build'

export type SlotSpec = {
  readonly item: ItemType
  readonly count?: number
  readonly enchantments?: Partial<Record<EnchantmentId, number>>
}

export type CatalogRecord = { readonly key: string; readonly seq: number; readonly envelope: SaveEnvelope }

export const CATALOG_SESSION_ID = 'catalog'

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

export type CatalogSave = {
  readonly records: ReadonlyArray<CatalogRecord>
  /** Why the game refused a slot's enchantments, by slot index; such a slot holds the plain item. */
  readonly refused: ReadonlyMap<number, string>
}

/** A survival world whose first inventory slots hold `slots`, written by the host's own save code. */
export const catalogRecords = (
  fixture: FixtureFile,
  slots: ReadonlyArray<SlotSpec>,
): CatalogSave => {
  const source = new Map(fixture.records.map((record) => [record.key, record.envelope]))
  const head = Option.getOrThrow(Effect.runSync(
    loadSession(fixture.sessionId).pipe(Effect.provide(Layer.succeed(StoragePort, memoryStorage(source)))),
  ))
  const stacks = slots.map((slot) => Result.getOrThrow(itemStack(slot.item as never, slot.count ?? 1)))
  const storage = storageFromInventory({
    slots: Array.from({ length: INVENTORY_SLOT_COUNT }, (_, index) => stacks[index]),
  })
  const enchantedItems: Record<string, string> = {}
  const refused = new Map<number, string>()
  slots.forEach((slot, index) => {
    const wanted = Object.entries(slot.enchantments ?? {}).filter(([, level]) => level > 0)
    if (wanted.length === 0) return
    const encoded = encodeEnchantedItem({
      item: slot.item,
      durability: storage.inventoryDurability[index] ?? null,
      enchantments: wanted.map(([id, level]) => ({ id: id as EnchantmentId, level: Result.getOrThrow(EnchantmentLevel.result(level)) })),
    })
    if (encoded.ok) enchantedItems[String(index)] = encoded.encoded
    else refused.set(index, encoded.issues.map((issue) => issue.reason).join(', '))
  })
  const written = new Map<string, SaveEnvelope>()
  Effect.runSync(saveSession({
    sessionId: CATALOG_SESSION_ID,
    revision: 'catalog-r1',
    metadata: head.metadata,
    state: {
      ...head.state,
      storage,
      workstations: { enchantmentSeed: 1, customNames: {}, enchantedItems, respawn: null },
    },
    chunks: [],
  }).pipe(Effect.provide(Layer.succeed(StoragePort, memoryStorage(written)))))
  return { records: [...written].map(([key, envelope], seq) => ({ key, seq, envelope })), refused }
}

import type { Page } from '@playwright/test'
import { StoragePort, SaveKey, type SaveEnvelope, type StorageService } from '@nerima-games/mc-save'
import { INVENTORY_SLOT_COUNT, itemStack, storageFromInventory, HungerPoints } from '@nerima-games/mc-sim'
import { Effect, Layer, Option, Result } from 'effect'

import { loadSession, makeSessionChunkSource, saveSession, type SessionMode } from '../../../../apps/web/session-persistence'
import { STORAGE_NAMESPACE } from '../../../../apps/web/storage-namespace'
import { clearDatabase } from '../../../helpers/database'
import { readFixture } from '../../../helpers/open-fixture'

const SESSION_ID = 's13-input'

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

export type Stage = {
  readonly items?: ReadonlyArray<readonly [item: string, count: number]>
  readonly mode?: SessionMode
  readonly hungerPoints?: number
}

/** F03's levelled pad with its own blocks, holding `items`; written by the host's save code, so no QA command runs. */
export const openStage = async (page: Page, stage: Stage): Promise<void> => {
  const fixture = readFixture('F03')
  const source = new Map(fixture.records.map((record) => [record.key, record.envelope]))
  const written = new Map<string, SaveEnvelope>()
  Effect.runSync(Effect.gen(function* () {
    const head = Option.getOrThrow(yield* loadSession(fixture.sessionId))
    const { chunks } = yield* makeSessionChunkSource(head, 'overworld', () => Effect.die(new Error('unsaved chunk')))
    const stacks = (stage.items ?? []).map(([item, count]) => Result.getOrThrow(itemStack(item as never, count)))
    yield* saveSession({
      sessionId: SESSION_ID,
      revision: 's13-input-r1',
      metadata: { ...head.metadata, mode: stage.mode ?? head.metadata.mode },
      state: {
        ...head.state,
        storage: storageFromInventory({ slots: Array.from({ length: INVENTORY_SLOT_COUNT }, (_, index) => stacks[index]) }),
        vitals: stage.hungerPoints === undefined
          ? head.state.vitals
          : { ...head.state.vitals, hungerPoints: HungerPoints(stage.hungerPoints) },
      },
      chunks,
    }).pipe(Effect.provide(Layer.succeed(StoragePort, memoryStorage(written))))
  }).pipe(Effect.provide(Layer.succeed(StoragePort, memoryStorage(source)))))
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
    records: [...written].map(([key, envelope], seq) => ({ key, seq, envelope })),
  })
  await page.goto(`/?${new URLSearchParams({ session: SESSION_ID }).toString()}`)
  await page.waitForFunction(() =>
    document.body.getAttribute('data-mc-compose-route') === 'session'
    && Number(document.body.getAttribute('data-frames')) > 0)
}

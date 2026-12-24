import { StoragePort, SaveKey, type SaveEnvelope, type StorageService } from '@nerima-games/mc-save'
import { INVENTORY_SLOT_COUNT, itemStack, storageFromInventory, HungerPoints } from '@nerima-games/mc-sim'
import { Effect, Layer, Option, Result } from 'effect'

import { loadSession, makeSessionChunkSource, saveSession, type SessionMode } from '../../apps/web/session-persistence'
import type { FixtureFile } from './build'

export const STAGE_SESSION_ID = 's13-input'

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

/** `fixture` with its own blocks, changed by `stage` and written by the host's save code. */
export const stageRecords = (
  fixture: FixtureFile,
  stage: Stage,
): Array<{ readonly key: string; readonly seq: number; readonly envelope: SaveEnvelope }> => {
  const source = new Map(fixture.records.map((record) => [record.key, record.envelope]))
  const written = new Map<string, SaveEnvelope>()
  Effect.runSync(Effect.gen(function* () {
    const head = Option.getOrThrow(yield* loadSession(fixture.sessionId))
    const { chunks } = yield* makeSessionChunkSource(head, 'overworld', () => Effect.die(new Error('unsaved chunk')))
    const stacks = (stage.items ?? []).map(([item, count]) => Result.getOrThrow(itemStack(item as never, count)))
    yield* saveSession({
      sessionId: STAGE_SESSION_ID,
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
  return [...written].map(([key, envelope], seq) => ({ key, seq, envelope }))
}

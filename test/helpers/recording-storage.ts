import { Effect, Option } from 'effect'
import {
  makeInMemoryStorage,
  type SaveKey,
  type StorageError,
  type StorageMutation,
  type StorageService,
} from '@nerima-games/mc-save'

export type RecordingStorage = {
  /** For the code under test: batches are recorded, and any write outside one dies. */
  readonly service: StorageService
  /** The same records, unrecorded and writable, for arranging and inspecting. */
  readonly records: StorageService
  /** Every batch offered, whether or not it was committed. */
  readonly batches: Array<ReadonlyArray<StorageMutation>>
  /** Runs once, just before the next batch is committed. */
  beforeNextCommit: Effect.Effect<unknown, StorageError> | undefined
  /** While set, the mutation at this index expects a record that is not there. */
  failingMutation: number | undefined
  readonly dump: Effect.Effect<ReadonlyArray<readonly [SaveKey, string]>, StorageError>
}

export const makeRecordingStorage: Effect.Effect<RecordingStorage> = Effect.gen(function* () {
  const records = yield* makeInMemoryStorage
  const batches: Array<ReadonlyArray<StorageMutation>> = []
  const recording: RecordingStorage = {
    records,
    batches,
    beforeNextCommit: undefined,
    failingMutation: undefined,
    dump: Effect.gen(function* () {
      const keys = [...yield* records.keys].sort()
      const envelopes = yield* records.readBatch(keys)
      return keys.map((key, index): readonly [SaveKey, string] => [key, JSON.stringify(envelopes[index])])
    }),
    service: {
      ...records,
      put: (key) => Effect.die(new Error(`"${key}" was written outside a batch`)),
      remove: (key) => Effect.die(new Error(`"${key}" was removed outside a batch`)),
      commitBatch: (mutations) =>
        Effect.gen(function* () {
          batches.push([...mutations])
          const before = recording.beforeNextCommit
          recording.beforeNextCommit = undefined
          if (before !== undefined) yield* before
          return yield* records.commitBatch(yield* withFailure(mutations))
        }),
    },
  }
  const withFailure = (mutations: ReadonlyArray<StorageMutation>) =>
    Effect.gen(function* () {
      const failing = recording.failingMutation
      const target = failing === undefined ? undefined : mutations[failing]
      if (target === undefined) return mutations
      const wrong = Option.match(yield* records.get(target.key), {
        onSome: () => Option.none(),
        onNone: () => Option.fromNullishOr(mutations.find((mutation) => mutation._tag === 'Put')?.envelope),
      })
      return mutations.map((mutation) => mutation === target ? { ...mutation, expected: wrong } : mutation)
    })
  return recording
})

const CHUNK_KEY = /^mc-compose\/session\/[^/]+\/(checkpoint\/)?revision\//u

export type BatchCounts = {
  readonly liveChunks: number
  readonly checkpointChunks: number
  readonly heads: number
  readonly removed: number
}

/** What one batch does, counted by the kind of record. */
export const batchCounts = (batch: ReadonlyArray<StorageMutation>): BatchCounts => {
  const count = (tag: StorageMutation['_tag'], matches: (key: string) => boolean): number =>
    batch.filter(({ _tag, key }) => _tag === tag && matches(key)).length
  return {
    liveChunks: count('Put', (key) => CHUNK_KEY.exec(key) !== null && !key.includes('/checkpoint/')),
    checkpointChunks: count('Put', (key) => CHUNK_KEY.exec(key) !== null && key.includes('/checkpoint/')),
    heads: count('Put', (key) => key.endsWith('/head')),
    removed: count('Remove', () => true),
  }
}

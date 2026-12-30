import { assert, describe, expect, it } from '@effect/vitest'
import { Effect, Option, Result } from 'effect'
import {
  encodeSave,
  SaveFormatName,
  SaveFormatVersion,
  SaveKey,
  sealSaveEnvelope,
  StoragePort,
  type StorageService,
} from '@nerima-games/mc-save'
import type { Dimension } from '@nerima-games/mc-worldgen'

import {
  loadSessionChunks,
  openSession,
  saveSession,
  saveSessionChanges,
  SESSION_FORMAT,
  sessionChunkKey,
  sessionHeadKey,
  sweepSessionRecords,
  type DeferredDimensionChunk,
  type SessionHead,
  type SessionMetadata,
  type SessionState,
} from '../apps/web/session-persistence'
import { chunk, coordOf, dimensionChunk, sessionState } from './fixtures/session-state'
import { batchCounts, makeRecordingStorage, type RecordingStorage } from './helpers/recording-storage'

const SESSION = 'world'
const metadata: SessionMetadata = { name: 'World', mode: 'survival', difficulty: 'normal' }
const checkpointHeadKey = SaveKey('mc-compose/session/world/checkpoint/head')

/** The marker of each chunk in a row of overworld chunks starting at 0,0. */
type Markers = ReadonlyArray<number>

const deferred = (dimension: Dimension, cx: number, marker: number): DeferredDimensionChunk => ({
  dimension,
  coord: coordOf(cx, 0),
  restore: () => chunk(cx, 0, marker),
})

const saveAll = (storage: StorageService, revision: string, markers: Markers, state: SessionState = sessionState(1)) =>
  saveSession({
    sessionId: SESSION,
    revision,
    metadata,
    state,
    chunks: markers.map((marker, cx) => dimensionChunk('overworld', cx, 0, marker)),
  }).pipe(Effect.provideService(StoragePort, storage))

const saveChanges = (
  storage: StorageService,
  { base, revision, markers, changed, seed = 1, state = sessionState(seed) }: {
    readonly base: string | undefined
    readonly revision: string
    readonly markers: Markers
    /** Indexes into `markers`; the others are passed as unchanged. */
    readonly changed: ReadonlyArray<number>
    readonly seed?: number
    readonly state?: SessionState
  },
) => {
  const chunks = markers.map((marker, cx) => deferred('overworld', cx, marker))
  return saveSessionChanges({
    sessionId: SESSION,
    revision,
    metadata,
    state,
    baseRevision: base,
    changed: chunks.filter((_, cx) => changed.includes(cx)),
    unchanged: chunks.filter((_, cx) => !changed.includes(cx)),
  }).pipe(Effect.provideService(StoragePort, storage))
}

const readWorld = (storage: StorageService) =>
  Effect.gen(function* () {
    const { _tag, head } = Option.getOrThrow(yield* openSession(SESSION))
    const markers: Array<number | undefined> = []
    for (const { chunk: saved } of yield* loadSessionChunks(head)) markers[saved.coord.cx] = saved.blocks[0]
    return { _tag, revision: head.revision, seed: head.state.seed, markers }
  }).pipe(Effect.provideService(StoragePort, storage))

/** Make the live revision unreadable, so the next open falls back to the checkpoint. */
const breakLiveHead = ({ records }: RecordingStorage) =>
  Effect.gen(function* () {
    const key = sessionHeadKey(SESSION)
    const envelope = Option.getOrThrow(yield* records.get(key))
    yield* records.put(key, { ...envelope, payload: { damaged: true } })
  })

const removeEveryRecord = ({ records }: RecordingStorage) =>
  Effect.gen(function* () {
    yield* Effect.forEach(yield* records.keys, records.remove, { discard: true })
  })

const lastBatchCounts = ({ batches }: RecordingStorage) => {
  const batch = batches.at(-1)
  return batch === undefined ? assert.fail('no batch was offered') : batchCounts(batch)
}

describe('saving only the changed chunks', () => {
  // Encodes and checks a few hundred chunks before the save it measures.
  it.effect('writes as many records in a world of 200 chunks as in one of 10', () =>
    Effect.gen(function* () {
      const countsFor = (size: number) =>
        Effect.gen(function* () {
          const storage = yield* makeRecordingStorage
          const markers = Array.from({ length: size }, () => 1)
          yield* saveAll(storage.service, 'r1', markers)
          yield* saveChanges(storage.service, { base: 'r1', revision: 'r2', markers, changed: [0, 1, 2] })
          yield* saveChanges(storage.service, { base: 'r2', revision: 'r3', markers, changed: [3, 4] })
          return lastBatchCounts(storage)
        })

      const small = yield* countsFor(10)

      expect(small).toEqual({ liveChunks: 2, checkpointChunks: 3, heads: 2, removed: 5 })
      expect(yield* countsFor(200)).toEqual(small)
    }), 60_000)

  it.effect('writes nothing when neither the state nor a chunk changed', () =>
    Effect.gen(function* () {
      const storage = yield* makeRecordingStorage
      yield* saveAll(storage.service, 'r1', [1, 2])
      const saved = yield* saveChanges(storage.service, { base: 'r1', revision: 'r2', markers: [1, 3], changed: [1], seed: 2 })
      const before = yield* storage.dump
      const batches = storage.batches.length

      const repeated = yield* saveChanges(storage.service, { base: 'r2', revision: 'r3', markers: [1, 3], changed: [], seed: 2 })

      expect(repeated).toEqual(saved)
      expect(storage.batches).toHaveLength(batches)
      expect(yield* storage.dump).toEqual(before)
    }))

  it.effect('writes only heads for a changed state once the checkpoint holds every chunk', () =>
    Effect.gen(function* () {
      const storage = yield* makeRecordingStorage
      const markers = [1, 2]
      yield* saveAll(storage.service, 'r1', markers)
      yield* saveChanges(storage.service, { base: 'r1', revision: 'r2', markers, changed: [], seed: 2 })
      yield* saveChanges(storage.service, { base: 'r2', revision: 'r3', markers, changed: [], seed: 3 })

      expect(lastBatchCounts(storage)).toEqual({ liveChunks: 0, checkpointChunks: 0, heads: 2, removed: 0 })
      expect(yield* readWorld(storage.service)).toEqual({ _tag: 'Live', revision: 'r3', seed: 3, markers })
    }))

  it.effect('drops a chunk the world no longer has', () =>
    Effect.gen(function* () {
      const storage = yield* makeRecordingStorage
      yield* saveAll(storage.service, 'r1', [1, 2])

      yield* saveChanges(storage.service, { base: 'r1', revision: 'r2', markers: [1], changed: [] })

      expect(yield* readWorld(storage.service)).toMatchObject({ _tag: 'Live', revision: 'r2', markers: [1] })
      expect(yield* storage.records.get(sessionChunkKey(SESSION, 'r1', 'overworld', coordOf(1, 0)))).toEqual(Option.none())
    }))

  it.effect('keeps a chunk no save touched readable from the live revision and the checkpoint', () =>
    Effect.gen(function* () {
      const storage = yield* makeRecordingStorage
      yield* saveAll(storage.service, 'r1', [1, 2, 3])
      yield* saveChanges(storage.service, { base: 'r1', revision: 'r2', markers: [4, 2, 3], changed: [0], seed: 2 })
      yield* saveChanges(storage.service, { base: 'r2', revision: 'r3', markers: [5, 2, 3], changed: [0], seed: 3 })
      const head = yield* saveChanges(storage.service, { base: 'r3', revision: 'r4', markers: [6, 2, 3], changed: [0], seed: 4 })

      expect(head.chunks.map(({ key }) => key).sort()).toEqual([
        'mc-compose/session/world/revision/r1/dimension/overworld/chunk/1/0',
        'mc-compose/session/world/revision/r1/dimension/overworld/chunk/2/0',
        'mc-compose/session/world/revision/r4/dimension/overworld/chunk/0/0',
      ])
      expect(yield* readWorld(storage.service)).toEqual({ _tag: 'Live', revision: 'r4', seed: 4, markers: [6, 2, 3] })
      // Two heads, and three chunks for each.
      expect(yield* storage.records.keys).toHaveLength(8)
      yield* breakLiveHead(storage)
      expect(yield* readWorld(storage.service)).toEqual({ _tag: 'Checkpoint', revision: 'r3', seed: 3, markers: [5, 2, 3] })
    }))

  for (const { name, base } of [
    { name: 'changed chunks', base: 'r2' },
    { name: 'every chunk', base: undefined },
  ]) {
    it.effect(`changes no record when any mutation of a save of ${name} fails`, () =>
      Effect.gen(function* () {
        const storage = yield* makeRecordingStorage
        yield* saveAll(storage.service, 'r1', [1, 2])
        yield* saveChanges(storage.service, { base: 'r1', revision: 'r2', markers: [3, 2], changed: [0] })
        const before = yield* storage.dump
        const save = saveChanges(storage.service, { base, revision: 'r3', markers: [3, 4], changed: [1], seed: 3 })

        storage.failingMutation = 0
        expect((yield* Effect.flip(save))._tag).toBe('StorageError')
        const size = storage.batches.at(-1)?.length ?? 0
        expect(size).toBeGreaterThan(4)
        for (let index = 0; index < size; index += 1) {
          storage.failingMutation = index
          const batches = storage.batches.length
          expect((yield* Effect.flip(save))._tag, `mutation ${String(index)}`).toBe('StorageError')
          expect(storage.batches, `mutation ${String(index)}`).toHaveLength(batches + 1)
          expect(yield* storage.dump, `mutation ${String(index)}`).toEqual(before)
        }

        storage.failingMutation = undefined
        yield* save
        expect(yield* readWorld(storage.service)).toEqual({ _tag: 'Live', revision: 'r3', seed: 3, markers: [3, 4] })
      }))
  }

  for (const version of [19, 20]) {
    it.effect(`writes one live chunk for one change in a world opened from format ${String(version)}`, () =>
      Effect.gen(function* () {
        const storage = yield* makeRecordingStorage
        const state: SessionState = { ...sessionState(1), redstone: { levers: [], outputs: [] }, portals: [] }
        yield* saveAll(storage.service, 'r1', [1, 2, 3], state)
        const headKey = sessionHeadKey(SESSION)
        const { payload } = Option.getOrThrow(yield* storage.records.get(headKey))
        assert(typeof payload === 'object' && payload !== null && 'state' in payload && typeof payload.state === 'object' && payload.state !== null)
        yield* storage.records.put(headKey, Result.getOrThrow(sealSaveEnvelope({
          format: SaveFormatName(SESSION_FORMAT.name),
          version: SaveFormatVersion(version),
          payload: { ...payload, state: { ...payload.state, brewing: { bottles: [null, null, null], ingredient: null, fuel: null, fuelCharges: 0, brewProgressSecs: 0 } } },
        })))

        const opened = Option.getOrThrow(
          yield* openSession(SESSION).pipe(Effect.provideService(StoragePort, storage.service)),
        )
        expect(opened._tag).toBe('Live')
        yield* saveChanges(storage.service, {
          base: opened.head.revision, revision: 'r2', markers: [4, 2, 3], changed: [0], state,
        })

        expect(lastBatchCounts(storage).liveChunks).toBe(1)
        expect(yield* readWorld(storage.service)).toMatchObject({ _tag: 'Live', revision: 'r2', markers: [4, 2, 3] })
        yield* breakLiveHead(storage)
        expect(yield* readWorld(storage.service)).toMatchObject({ _tag: 'Checkpoint', markers: [1, 2, 3] })
      }))
  }
})

describe('the keys a manifest may name', () => {
  const own = sessionChunkKey(SESSION, 'r1', 'overworld', coordOf(0, 0))
  for (const { name, key } of [
    { name: 'another session', key: sessionChunkKey('other', 'r1', 'overworld', coordOf(0, 0)) },
    { name: 'another coordinate', key: sessionChunkKey(SESSION, 'r1', 'overworld', coordOf(1, 0)) },
    { name: 'another dimension', key: sessionChunkKey(SESSION, 'r1', 'nether', coordOf(0, 0)) },
    { name: 'a checkpoint record', key: own.replace('/revision/', '/checkpoint/revision/') },
    { name: 'a second spelling of a revision', key: own.replace('/r1/', '/%721/') },
    { name: 'a revision that does not decode', key: own.replace('/r1/', '/%/') },
  ]) {
    it.effect(`rejects ${name}`, () =>
      Effect.gen(function* () {
        const storage = yield* makeRecordingStorage
        const head: SessionHead = {
          sessionId: SESSION,
          revision: 'r2',
          metadata,
          state: sessionState(1),
          chunks: [{ dimension: 'overworld', coord: coordOf(0, 0), key }],
        }
        yield* storage.records.put(
          sessionHeadKey(SESSION),
          Result.getOrThrow(sealSaveEnvelope(yield* encodeSave(SESSION_FORMAT, head))),
        )

        const failure = yield* Effect.flip(openSession(SESSION).pipe(Effect.provideService(StoragePort, storage.service)))

        assert(failure._tag === 'SessionCorruptError')
        expect(failure.liveFailure.reason).toContain('is not the chunk key')
      }))
  }
})

describe('writing every chunk when the stored session is not the base', () => {
  it.effect('writes every chunk without a base, even when both heads name one revision', () =>
    Effect.gen(function* () {
      const storage = yield* makeRecordingStorage
      const { records } = storage
      yield* saveAll(storage.service, 'r1', [1, 2])
      yield* records.put(checkpointHeadKey, Option.getOrThrow(yield* records.get(sessionHeadKey(SESSION))))
      for (const cx of [0, 1]) {
        const live = sessionChunkKey(SESSION, 'r1', 'overworld', coordOf(cx, 0))
        const checkpoint = SaveKey(live.replace('/revision/', '/checkpoint/revision/'))
        yield* records.put(checkpoint, Option.getOrThrow(yield* records.get(live)))
      }
      yield* records.remove(sessionChunkKey(SESSION, 'r1', 'overworld', coordOf(1, 0)))
      expect(yield* readWorld(storage.service)).toMatchObject({ _tag: 'Checkpoint', revision: 'r1', markers: [1, 2] })

      yield* saveChanges(storage.service, { base: undefined, revision: 'r2', markers: [1, 2], changed: [] })

      expect(lastBatchCounts(storage)).toMatchObject({ liveChunks: 2, checkpointChunks: 0 })
      expect(yield* readWorld(storage.service)).toMatchObject({ _tag: 'Live', revision: 'r2', markers: [1, 2] })
    }))

  it.effect('writes every chunk when a record of the last save has gone', () =>
    Effect.gen(function* () {
      const storage = yield* makeRecordingStorage
      yield* saveAll(storage.service, 'r1', [1, 2, 3])
      yield* saveChanges(storage.service, { base: 'r1', revision: 'r2', markers: [4, 2, 3], changed: [0] })
      yield* storage.records.remove(sessionChunkKey(SESSION, 'r2', 'overworld', coordOf(0, 0)))

      yield* saveChanges(storage.service, { base: 'r2', revision: 'r3', markers: [4, 5, 3], changed: [1] })

      expect(lastBatchCounts(storage).liveChunks).toBe(3)
      expect(yield* readWorld(storage.service)).toMatchObject({ _tag: 'Live', revision: 'r3', markers: [4, 5, 3] })
      // The damaged r2 did not replace the checkpoint.
      yield* breakLiveHead(storage)
      expect(yield* readWorld(storage.service)).toMatchObject({ _tag: 'Checkpoint', revision: 'r1', markers: [1, 2, 3] })
    }))

  it.effect('writes every chunk when the base does not hold one passed as unchanged', () =>
    Effect.gen(function* () {
      const storage = yield* makeRecordingStorage
      yield* saveAll(storage.service, 'r1', [1])

      yield* saveChanges(storage.service, { base: 'r1', revision: 'r2', markers: [1, 2], changed: [] })

      expect(lastBatchCounts(storage).liveChunks).toBe(2)
      expect(yield* readWorld(storage.service)).toMatchObject({ _tag: 'Live', markers: [1, 2] })
    }))

  it.effect('opens the last saver\'s world while two pages save in turn', () =>
    Effect.gen(function* () {
      const storage = yield* makeRecordingStorage
      yield* saveAll(storage.service, 'r1', [1, 2])
      const pages = [{ base: 'r1', markers: [1, 2] }, { base: 'r1', markers: [1, 2] }]

      for (let turn = 0; turn < 6; turn += 1) {
        const page = pages[turn % 2]!
        const changed = turn % 3 === 0 ? 0 : 1
        page.markers = page.markers.map((marker, cx) => cx === changed ? turn + 3 : marker)
        const head = yield* saveChanges(storage.service, {
          base: page.base, revision: `turn-${String(turn)}`, markers: page.markers, changed: [changed],
        })
        page.base = head.revision

        expect(yield* readWorld(storage.service)).toMatchObject({
          _tag: 'Live', revision: `turn-${String(turn)}`, markers: page.markers,
        })
      }
    }))

  it.effect('writes every chunk when another page publishes just before the commit', () =>
    Effect.gen(function* () {
      const storage = yield* makeRecordingStorage
      yield* saveAll(storage.service, 'r1', [1, 2])
      storage.beforeNextCommit = Effect.orDie(saveAll(storage.records, 'other-page', [8, 9]))

      yield* saveChanges(storage.service, { base: 'r1', revision: 'r2', markers: [3, 2], changed: [0] })

      expect(lastBatchCounts(storage).liveChunks).toBe(2)
      expect(yield* readWorld(storage.service)).toMatchObject({ _tag: 'Live', revision: 'r2', markers: [3, 2] })
      yield* breakLiveHead(storage)
      expect(yield* readWorld(storage.service)).toMatchObject({ _tag: 'Checkpoint', revision: 'other-page', markers: [8, 9] })
    }))

  it.effect('writes every chunk when the database is emptied just before the commit', () =>
    Effect.gen(function* () {
      const storage = yield* makeRecordingStorage
      yield* saveAll(storage.service, 'r1', [1, 2, 3])
      storage.beforeNextCommit = removeEveryRecord(storage)

      yield* saveChanges(storage.service, { base: 'r1', revision: 'r2', markers: [4, 2, 3], changed: [0] })

      expect(lastBatchCounts(storage)).toEqual({ liveChunks: 3, checkpointChunks: 0, heads: 1, removed: 0 })
      expect(yield* readWorld(storage.service)).toMatchObject({ _tag: 'Live', revision: 'r2', markers: [4, 2, 3] })
    }))

  it.effect('fails without writing when the session changes again during the full save', () =>
    Effect.gen(function* () {
      const storage = yield* makeRecordingStorage
      yield* saveAll(storage.service, 'r1', [1])
      storage.beforeNextCommit = Effect.orDie(saveAll(storage.records, 'other-page', [8]))

      const failure = yield* Effect.flip(
        saveChanges(storage.service, { base: undefined, revision: 'r2', markers: [3], changed: [0] }),
      )

      expect(failure._tag).toBe('StorageError')
      expect(yield* readWorld(storage.service)).toMatchObject({ _tag: 'Live', revision: 'other-page', markers: [8] })
    }))

  it.effect('rejects a coordinate passed as both changed and unchanged', () =>
    Effect.gen(function* () {
      const storage = yield* makeRecordingStorage
      yield* saveAll(storage.service, 'r1', [1])
      const before = yield* storage.dump

      const failure = yield* Effect.flip(saveSessionChanges({
        sessionId: SESSION,
        revision: 'r2',
        metadata,
        state: sessionState(1),
        baseRevision: 'r1',
        changed: [deferred('overworld', 0, 2)],
        unchanged: [deferred('overworld', 0, 1)],
      }).pipe(Effect.provideService(StoragePort, storage.service)))

      expect(failure).toMatchObject({ _tag: 'SessionManifestError', reason: 'duplicate-coordinate', dimension: 'overworld' })
      expect(yield* storage.dump).toEqual(before)
    }))
})

const sweep = (storage: StorageService) =>
  sweepSessionRecords(SESSION).pipe(Effect.provideService(StoragePort, storage))

/** Records no head names, as a save an older build never finished leaves them. */
const addLeftovers = ({ records }: RecordingStorage, revisions: ReadonlyArray<string> = ['r0']) =>
  Effect.gen(function* () {
    const envelope = Option.getOrThrow(yield* records.get(sessionHeadKey(SESSION)))
    const keys = revisions.flatMap((revision) => {
      const live = sessionChunkKey(SESSION, revision, 'overworld', coordOf(0, 0))
      return [live, SaveKey(live.replace('/revision/', '/checkpoint/revision/'))]
    })
    yield* Effect.forEach(keys, (key) => records.put(key, envelope), { discard: true })
    return keys
  })

const storedAmong = ({ records }: RecordingStorage, keys: ReadonlyArray<SaveKey>) =>
  records.keys.pipe(Effect.map((stored) => keys.filter((key) => stored.includes(key))))

describe('removing the records neither head names', () => {
  it.effect('removes them and keeps every chunk of the live revision and the checkpoint', () =>
    Effect.gen(function* () {
      const storage = yield* makeRecordingStorage
      yield* saveAll(storage.service, 'r1', [1, 2])
      yield* saveChanges(storage.service, { base: 'r1', revision: 'r2', markers: [3, 2], changed: [0], seed: 2 })
      // Not a chunk record, so not the sweep's to judge.
      const unrelated = SaveKey('mc-compose/session/world/unrelated')
      yield* storage.records.put(unrelated, Option.getOrThrow(yield* storage.records.get(sessionHeadKey(SESSION))))
      const before = yield* storage.dump
      yield* addLeftovers(storage)

      yield* sweep(storage.service)

      expect(yield* storage.dump).toEqual(before)
      expect(yield* readWorld(storage.service)).toEqual({ _tag: 'Live', revision: 'r2', seed: 2, markers: [3, 2] })
      yield* breakLiveHead(storage)
      expect(yield* readWorld(storage.service)).toEqual({ _tag: 'Checkpoint', revision: 'r1', seed: 1, markers: [1, 2] })
    }))

  it.effect('removes them in a world that has no checkpoint yet', () =>
    Effect.gen(function* () {
      const storage = yield* makeRecordingStorage
      yield* saveAll(storage.service, 'r1', [1, 2])
      const before = yield* storage.dump
      yield* addLeftovers(storage)

      yield* sweep(storage.service)

      expect(yield* storage.dump).toEqual(before)
    }))

  // Each id is a prefix of the other world's id or of its own record keys.
  for (const other of ['world-2', 'wor', 'world/revision']) {
    it.effect(`keeps every record of the world "${other}"`, () =>
      Effect.gen(function* () {
        const storage = yield* makeRecordingStorage
        yield* saveAll(storage.service, 'r1', [1])
        yield* saveSession({
          sessionId: other,
          revision: 'r1',
          metadata,
          state: sessionState(1),
          chunks: [dimensionChunk('overworld', 0, 0, 7)],
        }).pipe(Effect.provideService(StoragePort, storage.service))
        const othersLeftover = sessionChunkKey(other, 'r0', 'overworld', coordOf(0, 0))
        yield* storage.records.put(
          othersLeftover,
          Option.getOrThrow(yield* storage.records.get(sessionHeadKey(other))),
        )
        const before = yield* storage.dump
        yield* addLeftovers(storage)

        yield* sweep(storage.service)

        expect(yield* storage.dump).toEqual(before)
      }))
  }

  const damage = (key: SaveKey) => ({ records }: RecordingStorage) =>
    Effect.gen(function* () {
      const envelope = Option.getOrThrow(yield* records.get(key))
      yield* records.put(key, { ...envelope, payload: { damaged: true } })
    })
  const fromNewerBuild = (key: SaveKey) => ({ records }: RecordingStorage) =>
    Effect.gen(function* () {
      const { payload } = Option.getOrThrow(yield* records.get(key))
      yield* records.put(key, Result.getOrThrow(sealSaveEnvelope({
        format: SaveFormatName(SESSION_FORMAT.name),
        version: SaveFormatVersion(SESSION_FORMAT.version + 1),
        payload,
      })))
    })
  for (const { name, head, spoil } of [
    { name: 'the live head is absent', head: sessionHeadKey(SESSION), spoil: undefined },
    { name: 'the live head is damaged', head: sessionHeadKey(SESSION), spoil: damage },
    { name: 'the live head is from a newer build', head: sessionHeadKey(SESSION), spoil: fromNewerBuild },
    { name: 'the checkpoint head is damaged', head: checkpointHeadKey, spoil: damage },
    { name: 'the checkpoint head is from a newer build', head: checkpointHeadKey, spoil: fromNewerBuild },
  ]) {
    it.effect(`removes nothing when ${name}`, () =>
      Effect.gen(function* () {
        const storage = yield* makeRecordingStorage
        yield* saveAll(storage.service, 'r1', [1])
        yield* saveChanges(storage.service, { base: 'r1', revision: 'r2', markers: [2], changed: [0] })
        const leftovers = yield* addLeftovers(storage)
        const intact = Option.getOrThrow(yield* storage.records.get(head))
        yield* spoil === undefined ? storage.records.remove(head) : spoil(head)(storage)
        const before = yield* storage.dump
        const batches = storage.batches.length

        yield* sweep(storage.service)

        expect(storage.batches).toHaveLength(batches)
        expect(yield* storage.dump).toEqual(before)
        yield* storage.records.put(head, intact)
        yield* sweep(storage.service)
        expect(yield* storedAmong(storage, leftovers)).toEqual([])
      }))
  }

  it.effect('removes nothing when another save lands between reading the heads and listing the keys', () =>
    Effect.gen(function* () {
      const storage = yield* makeRecordingStorage
      yield* saveAll(storage.service, 'r1', [1, 2])
      const leftovers = yield* addLeftovers(storage)
      let afterSave: ReadonlyArray<unknown> = []
      const listingAfterASave: StorageService = {
        ...storage.service,
        keys: Effect.gen(function* () {
          yield* Effect.orDie(saveAll(storage.records, 'other-page', [8, 9]))
          afterSave = yield* storage.dump
          return yield* storage.records.keys
        }),
      }

      const failure = yield* Effect.flip(sweep(listingAfterASave))

      expect(failure._tag).toBe('StorageError')
      expect(yield* storage.dump).toEqual(afterSave)
      expect(yield* readWorld(storage.service)).toMatchObject({ _tag: 'Live', revision: 'other-page', markers: [8, 9] })
      yield* sweep(storage.service)
      expect(yield* storedAmong(storage, leftovers)).toEqual([])
    }))

  // A save always moves the live head; each guard is also held on its own.
  for (const { name, saved, change } of [
    { name: 'the live head', saved: ['r2'], change: sessionHeadKey(SESSION) },
    { name: 'the checkpoint head', saved: ['r2'], change: checkpointHeadKey },
    { name: 'a first checkpoint head', saved: [], change: checkpointHeadKey },
  ]) {
    it.effect(`removes nothing when ${name} is written just before the removal`, () =>
      Effect.gen(function* () {
        const storage = yield* makeRecordingStorage
        yield* saveAll(storage.service, 'r1', [1])
        for (const revision of saved) {
          yield* saveChanges(storage.service, { base: 'r1', revision, markers: [2], changed: [0] })
        }
        const leftovers = yield* addLeftovers(storage)
        storage.beforeNextCommit = Effect.gen(function* () {
          const envelope = Option.getOrThrow(yield* storage.records.get(sessionHeadKey(SESSION)))
          yield* storage.records.put(change, { ...envelope, payload: { rewritten: true } })
        })

        const failure = yield* Effect.flip(sweep(storage.service))

        expect(failure._tag).toBe('StorageError')
        expect(yield* storedAmong(storage, leftovers)).toEqual(leftovers)
      }))
  }

  it.effect('removes in bounded batches and stops at the first one another save beats', () =>
    Effect.gen(function* () {
      const storage = yield* makeRecordingStorage
      yield* saveAll(storage.service, 'r1', [1])
      const leftovers = yield* addLeftovers(storage, Array.from({ length: 300 }, (_, index) => `old-${String(index)}`))
      const batches = storage.batches.length
      storage.beforeNextCommit = Effect.sync(() => {
        storage.beforeNextCommit = Effect.orDie(saveAll(storage.records, 'other-page', [8]))
      })

      const failure = yield* Effect.flip(sweep(storage.service))

      expect(failure._tag).toBe('StorageError')
      expect(storage.batches).toHaveLength(batches + 2)
      expect(yield* storedAmong(storage, leftovers)).toHaveLength(leftovers.length - 256)

      yield* sweep(storage.service)

      expect(storage.batches.slice(batches + 2).map(batchCounts)).toEqual([
        // Each batch puts both heads back.
        { liveChunks: 0, checkpointChunks: 0, heads: 2, removed: 256 },
        { liveChunks: 0, checkpointChunks: 0, heads: 2, removed: 88 },
      ])
      expect(yield* storedAmong(storage, leftovers)).toEqual([])
    }))
})

describe('yielding during a save', () => {
  it.live('lets a frame run only once the budget is spent, and reads it before each chunk', () =>
    Effect.gen(function* () {
      const storage = yield* makeRecordingStorage
      let budget = Number.MAX_SAFE_INTEGER
      let frameRan = false
      const frameRanAfterChunk: Array<boolean> = []

      yield* saveSession({
        sessionId: SESSION,
        revision: 'r1',
        metadata,
        state: sessionState(1),
        chunks: [0, 1, 2, 3].map((cx) => dimensionChunk('overworld', cx, 0, 1)),
        yieldBudgetMillis: () => budget,
        onProgress: (completed) => {
          if (completed === 0) setImmediate(() => { frameRan = true })
          else frameRanAfterChunk.push(frameRan)
          if (completed === 2) budget = 0
        },
      }).pipe(Effect.provideService(StoragePort, storage.service))

      expect(frameRanAfterChunk).toEqual([false, false, true, true])
    }))
})

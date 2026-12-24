import { assert, describe, expect, it } from '@effect/vitest'
import { Context, Effect, Option, Schema } from 'effect'
import { SaveDecodeError, SaveKey, StoragePort } from '@nerima-games/mc-save'

import { createChunkArchive, type ChunkArchive } from '../apps/web/chunk-archive'
import {
  loadSessionChunks,
  openSession,
  type OpenedSession,
  type SessionHead,
  type SessionMetadata,
} from '../apps/web/session-persistence'
import { createSessionPublisher, openedLiveRevision } from '../apps/web/session-publisher'
import { chunk, sessionState } from './fixtures/session-state'
import { batchCounts, makeRecordingStorage, type BatchCounts, type RecordingStorage } from './helpers/recording-storage'

const SESSION = 'world'
const metadata: SessionMetadata = { name: 'World', mode: 'survival', difficulty: 'normal' }

type Page = {
  readonly archive: ChunkArchive
  readonly edit: (cx: number, marker: number) => void
  readonly save: (seed: number) => Effect.Effect<void, unknown>
}

type SavedWorld = {
  readonly opened: Option.Option<OpenedSession>
  readonly markers: ReadonlyMap<number, number | undefined>
}

const readWorld = ({ records }: RecordingStorage) =>
  Effect.gen(function* () {
    const opened = yield* openSession(SESSION)
    const chunks = Option.isSome(opened) ? yield* loadSessionChunks(opened.value.head) : []
    const markers = new Map<number, number | undefined>()
    for (const { chunk: saved } of chunks) markers.set(saved.coord.cx, saved.blocks[0])
    return { opened, markers } satisfies SavedWorld
  }).pipe(Effect.provideService(StoragePort, records))

let revisions = 0
const newRevision = (): string => {
  revisions += 1
  return `revision-${String(revisions)}`
}

/** What the host does when it opens the session: fill the archive, then save from it. */
const openPage = (
  storage: RecordingStorage,
  currentMetadata: () => SessionMetadata = () => metadata,
): Effect.Effect<Page, unknown> =>
  Effect.gen(function* () {
    const { opened, markers } = yield* readWorld(storage)
    const archive = createChunkArchive()
    for (const [cx, marker] of markers) archive.putSaved('overworld', chunk(cx, 0, marker ?? 0))
    const publish = createSessionPublisher({
      sessionId: SESSION,
      metadata: currentMetadata,
      baseRevision: openedLiveRevision(opened),
      storageContext: Context.make(StoragePort, storage.service),
      runStorage: Effect.runPromise,
      newRevision,
    })
    return {
      archive,
      edit: (cx, marker) => { archive.put('overworld', chunk(cx, 0, marker)) },
      save: (seed) => Effect.tryPromise({
        // As the coordinator does: the captured chunks count as saved only once published.
        try: async () => {
          const captured = archive.capture()
          await publish(sessionState(seed), captured)
          archive.markSaved(captured)
        },
        catch: (cause) => cause,
      }),
    }
  })

const lastBatchCounts = ({ batches }: RecordingStorage): BatchCounts => {
  const batch = batches.at(-1)
  return batch === undefined ? assert.fail('no batch was offered') : batchCounts(batch)
}

/** Both heads name one revision, and only the checkpoint still has every chunk of it. */
const damageCheckpointedRevision = ({ records }: RecordingStorage) =>
  Effect.gen(function* () {
    const prefix = 'mc-compose/session/world/'
    const live = (yield* records.keys).filter((key) => !key.startsWith(`${prefix}checkpoint/`))
    for (const key of live) {
      const envelope = Option.getOrThrow(yield* records.get(key))
      yield* records.put(SaveKey(key.replace(prefix, `${prefix}checkpoint/`)), envelope)
    }
    yield* records.remove(live.find((key) => key.includes('/chunk/')) ?? assert.fail('no live chunk is stored'))
  })

const stateOf = ({ opened, markers }: SavedWorld) => ({
  tag: Option.getOrThrow(opened)._tag,
  seed: Option.getOrThrow(opened).head.state.seed,
  markers: Object.fromEntries(markers),
})

describe('the revision a page can save changes against', () => {
  const head: SessionHead = { sessionId: SESSION, revision: 'r1', metadata, state: sessionState(1), chunks: [] }

  it('is the opened live revision only', () => {
    const liveFailure = new SaveDecodeError({ format: 'test', version: 0, reason: 'damaged' })

    expect(openedLiveRevision(Option.some({ _tag: 'Live', head }))).toBe('r1')
    expect(openedLiveRevision(Option.some({ _tag: 'Checkpoint', head, liveFailure }))).toBeUndefined()
    expect(openedLiveRevision(Option.none())).toBeUndefined()
  })
})

describe('publishing a captured archive', () => {
  const newWorld = Effect.gen(function* () {
    const storage = yield* makeRecordingStorage
    const page = yield* openPage(storage)
    for (const cx of [0, 1, 2]) page.edit(cx, 1)
    yield* page.save(1)
    return { storage, page }
  })

  it.effect('writes every chunk of a new world, then only what changed', () =>
    Effect.gen(function* () {
      const { storage, page } = yield* newWorld
      expect(lastBatchCounts(storage).liveChunks).toBe(3)

      page.edit(1, 2)
      yield* page.save(2)

      expect(lastBatchCounts(storage).liveChunks).toBe(1)
      expect(stateOf(yield* readWorld(storage))).toEqual({ tag: 'Live', seed: 2, markers: { 0: 1, 1: 2, 2: 1 } })
      const batches = storage.batches.length
      yield* page.save(2)
      expect(storage.batches).toHaveLength(batches)
    }))

  it.effect('saves the metadata the page holds at each publication', () =>
    Effect.gen(function* () {
      const storage = yield* makeRecordingStorage
      let current = metadata
      const page = yield* openPage(storage, () => current)
      page.edit(0, 1)
      yield* page.save(1)

      current = { ...metadata, difficulty: 'hard' }
      yield* page.save(1)

      const { opened } = yield* readWorld(storage)
      expect(Option.getOrThrow(opened).head.metadata).toEqual(current)
    }))

  it.effect('writes only what changed after opening a live revision', () =>
    Effect.gen(function* () {
      const { storage } = yield* newWorld
      const reopened = yield* openPage(storage)
      reopened.edit(2, 5)

      yield* reopened.save(2)

      expect(lastBatchCounts(storage).liveChunks).toBe(1)
      expect(stateOf(yield* readWorld(storage))).toEqual({ tag: 'Live', seed: 2, markers: { 0: 1, 1: 1, 2: 5 } })
    }))

  it.effect('writes a change again after the save that carried it failed', () =>
    Effect.gen(function* () {
      const { storage, page } = yield* newWorld
      const before = yield* storage.dump
      page.edit(0, 4)
      storage.failingMutation = 0
      yield* Effect.flip(page.save(2))
      expect(yield* storage.dump).toEqual(before)
      storage.failingMutation = undefined

      page.edit(1, 5)
      yield* page.save(3)

      expect(lastBatchCounts(storage).liveChunks).toBe(2)
      expect(stateOf(yield* readWorld(storage))).toEqual({ tag: 'Live', seed: 3, markers: { 0: 4, 1: 5, 2: 1 } })
    }))

  it.effect('saves the captured content when a chunk changes while every chunk is written instead', () =>
    Effect.gen(function* () {
      const { storage, page } = yield* newWorld
      page.edit(0, 4)
      storage.beforeNextCommit = Effect.gen(function* () {
        yield* Effect.forEach(yield* storage.records.keys, storage.records.remove, { discard: true })
        page.edit(0, 7)
        page.edit(1, 8)
      })

      yield* page.save(2)

      expect(lastBatchCounts(storage).liveChunks).toBe(3)
      expect(stateOf(yield* readWorld(storage))).toEqual({ tag: 'Live', seed: 2, markers: { 0: 4, 1: 1, 2: 1 } })
      yield* page.save(3)
      expect(lastBatchCounts(storage).liveChunks).toBe(2)
      expect(stateOf(yield* readWorld(storage))).toEqual({ tag: 'Live', seed: 3, markers: { 0: 7, 1: 8, 2: 1 } })
    }))

  it.effect('writes every chunk until one save succeeds after opening the checkpoint', () =>
    Effect.gen(function* () {
      const { storage } = yield* newWorld
      yield* damageCheckpointedRevision(storage)
      expect(stateOf(yield* readWorld(storage))).toMatchObject({ tag: 'Checkpoint', seed: 1 })
      const recovered = yield* openPage(storage)

      storage.failingMutation = 0
      yield* Effect.flip(recovered.save(3))
      expect(lastBatchCounts(storage).liveChunks).toBe(3)
      storage.failingMutation = undefined
      yield* recovered.save(3)
      expect(lastBatchCounts(storage).liveChunks).toBe(3)
      yield* recovered.save(4)

      expect(lastBatchCounts(storage).liveChunks).toBe(0)
      expect(stateOf(yield* readWorld(storage))).toEqual({ tag: 'Live', seed: 4, markers: { 0: 1, 1: 1, 2: 1 } })
    }))

  const Command = Schema.Struct({
    kind: Schema.Literals(['edit', 'save', 'failed save', 'reopen', 'other page saves', 'empty the database']),
    cx: Schema.Literals([0, 1, 2]),
    marker: Schema.Literals([1, 2, 3, 4]),
  })

  it.effect.prop(
    'always opens the last world a save published',
    { commands: Schema.Array(Command).check(Schema.isMaxLength(8)) },
    ({ commands }) =>
      Effect.gen(function* () {
        const storage = yield* makeRecordingStorage
        let page = yield* openPage(storage)
        let memory = new Map<number, number | undefined>()
        let published: ReadonlyMap<number, number | undefined> | undefined
        let seed = 0
        for (const { kind, cx, marker } of commands) {
          seed += 1
          switch (kind) {
            case 'edit':
              page.edit(cx, marker)
              memory.set(cx, marker)
              break
            case 'save':
              yield* page.save(seed)
              published = new Map(memory)
              break
            case 'failed save':
              storage.failingMutation = 0
              yield* Effect.flip(page.save(seed))
              storage.failingMutation = undefined
              break
            case 'reopen':
              page = yield* openPage(storage)
              memory = new Map(published)
              break
            case 'other page saves': {
              const other = yield* openPage(storage)
              other.edit(cx, marker)
              yield* other.save(seed)
              published = new Map(published).set(cx, marker)
              break
            }
            case 'empty the database':
              yield* Effect.forEach(yield* storage.records.keys, storage.records.remove, { discard: true })
              published = undefined
              break
          }
          const { opened, markers } = yield* readWorld(storage)
          expect(Option.map(opened, ({ _tag }) => _tag)).toEqual(
            published === undefined ? Option.none() : Option.some('Live'),
          )
          expect(markers).toEqual(published ?? new Map())
        }
      }),
    { timeout: 60_000, arbitrary: { runs: 15 } },
  )
})

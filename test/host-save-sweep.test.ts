import { assert, describe, it } from '@effect/vitest'
import { Context, Effect, Option } from 'effect'
import { makeInMemoryStorage, StoragePort } from '@nerima-games/mc-save'
import { expect, vi } from 'vitest'

import { createHostFrameBoundary } from '../apps/web/entrypoints/host-frame'
import { createHostSaveState, createHostSessionSave } from '../apps/web/entrypoints/host-save-snapshot'
import { saveSession, sessionChunkKey, sessionHeadKey, type SessionState } from '../apps/web/session-persistence'
import { createSessionSaveCoordinator } from '../apps/web/session-save-coordinator'
import { savedArchive } from './helpers/chunk-archive'
import { coordOf, dimensionChunk, sessionState } from './fixtures/session-state'

vi.mock('../apps/web/session-save-coordinator', () => ({ createSessionSaveCoordinator: vi.fn() }))

describe('the save the host builds', () => {
  it.effect('sweeps the records of its own session, and leaves them alone once the page gave the world up', () =>
    Effect.gen(function* () {
      const storage = yield* makeInMemoryStorage
      yield* saveSession({
        sessionId: 'swept',
        revision: 'r1',
        metadata: { name: 'World', mode: 'survival', difficulty: 'normal' },
        state: sessionState(1),
        chunks: [dimensionChunk('overworld', 0, 0, 1)],
      }).pipe(Effect.provideService(StoragePort, storage))
      const leftover = sessionChunkKey('swept', 'r0', 'overworld', coordOf(0, 0))
      yield* storage.put(leftover, Option.getOrThrow(yield* storage.get(sessionHeadKey('swept'))))
      const saveState = createHostSaveState()
      let superseded = false
      let restored = false
      createHostSessionSave({
        quit: { progress: () => {}, saving: () => false },
        onFailure: () => {},
        archive: savedArchive(),
        dimensionContexts: () => [],
        currentGeneration: saveState.dirtyGeneration.get,
        savedGeneration: saveState.savedGeneration,
        frameBoundary: createHostFrameBoundary().frameBoundary,
        snapshot: () => { throw new Error('nothing is saved here') },
        sessionId: 'swept',
        sessionMetadata: () => ({ name: 'World', mode: 'survival', difficulty: 'normal' }),
        baseRevision: 'r1',
        loadedSession: true,
        journalStorage: () => { throw new Error('journal is not used') },
        journalPersistent: false,
        worldLockHeld: () => false,
        journalEnabled: () => false,
        finishFrame: () => {},
        superseded: () => superseded,
        storageContext: Context.make(StoragePort, {
          ...storage,
          // The page is brought back while a save it had started is still reading.
          get: (key) => Effect.tap(storage.get(key), () => Effect.sync(() => { superseded = restored })),
        }),
        runStorage: (effect) => Effect.runPromise(effect),
      })
      const options = vi.mocked(createSessionSaveCoordinator<{ readonly state: SessionState; readonly revision: string }>).mock.lastCall?.[0]
      assert(options?.sweep !== undefined)
      const { sweep, publish } = options

      yield* Effect.promise(sweep)

      assert(!(yield* storage.keys).includes(leftover))

      const savedHead = yield* storage.get(sessionHeadKey('swept'))
      restored = true
      yield* Effect.promise(() =>
        expect(publish({ state: { state: sessionState(2), revision: 'r2' }, chunks: [] }, [])).rejects.toMatchObject({ _tag: 'StorageError' }))
      expect(yield* storage.get(sessionHeadKey('swept'))).toEqual(savedHead)
      restored = false
      superseded = false
      yield* Effect.promise(() => publish({ state: { state: sessionState(2), revision: 'r3' }, chunks: [] }, []))
      expect(yield* storage.get(sessionHeadKey('swept'))).not.toEqual(savedHead)
    }))
})

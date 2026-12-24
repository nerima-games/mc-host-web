import { assert, describe, it } from '@effect/vitest'
import { Context, Effect, Option } from 'effect'
import { makeInMemoryStorage, StoragePort } from '@nerima-games/mc-save'
import { vi } from 'vitest'

import { createHostFrameBoundary } from '../apps/web/entrypoints/host-frame'
import { createHostSaveState, createHostSessionSave } from '../apps/web/entrypoints/host-save-snapshot'
import { saveSession, sessionChunkKey, sessionHeadKey } from '../apps/web/session-persistence'
import { createSessionSaveCoordinator } from '../apps/web/session-save-coordinator'
import { savedArchive } from './helpers/chunk-archive'
import { coordOf, dimensionChunk, sessionState } from './fixtures/session-state'

vi.mock('../apps/web/session-save-coordinator', () => ({ createSessionSaveCoordinator: vi.fn() }))

describe('the save the host builds', () => {
  it.effect('sweeps the records of its own session', () =>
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
        storageContext: Context.make(StoragePort, storage),
        runStorage: (effect) => Effect.runPromise(effect),
      })
      const sweep = vi.mocked(createSessionSaveCoordinator).mock.lastCall?.[0].sweep
      assert(sweep !== undefined)

      yield* Effect.promise(sweep)

      assert(!(yield* storage.keys).includes(leftover))
    }))
})

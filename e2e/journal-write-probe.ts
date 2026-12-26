import { Context, Effect } from 'effect'
import { makeInMemoryStorage, StoragePort } from '@nerima-games/mc-save'

import { createChunkArchive } from '../apps/web/chunk-archive'
import { createHostFrameBoundary } from '../apps/web/entrypoints/host-frame'
import { createHostSaveState, createHostSessionSave } from '../apps/web/entrypoints/host-save-snapshot'
import { journalSnapshot } from '../test/fixtures/journal-snapshot'
import { chunk, sessionState } from '../test/fixtures/session-state'

export const measureJournalWrites = (): ReadonlyArray<{ count: number; millis: number; characters: number }> => {
  const samples: Array<{ count: number; millis: number; characters: number }> = []
  for (const count of [1, 25, 100]) {
    for (let trial = 0; trial < 3; trial += 1) {
      const state = sessionState(1)
      const archive = createChunkArchive()
      for (let index = 0; index < count; index += 1) archive.put('overworld', chunk(index, 0, 2))
      const saveState = createHostSaveState()
      const { frameBoundary } = createHostFrameBoundary()
      const storage = Effect.runSync(makeInMemoryStorage)
      const sessionId = `journal-measure-${count}-${trial}`
      const key = `tsumiki-lands:unload-journal:${sessionId}`
      localStorage.removeItem(key)
      const save = createHostSessionSave({
        archive,
        onFailure: () => {},
        dimensionContexts: () => [],
        currentGeneration: saveState.dirtyGeneration.get,
        savedGeneration: saveState.savedGeneration,
        frameBoundary,
        snapshot: () => journalSnapshot(state, state.seed),
        sessionId,
        sessionMetadata: () => ({ name: 'World', mode: 'survival', difficulty: 'normal' }),
        storageContext: Context.make(StoragePort, storage),
        runStorage: Effect.runPromise,
        baseRevision: undefined,
        loadedSession: false,
        journalStorage: () => localStorage,
        journalPersistent: true,
        worldLockHeld: () => true,
        journalEnabled: () => true,
        finishFrame: () => {},
        quit: { progress: () => {}, saving: () => false },
        superseded: () => false,
      })
      save.startJournal()
      const start = performance.now()
      const outcome = save.writeJournal()
      const millis = performance.now() - start
      const raw = localStorage.getItem(key)
      if (outcome !== 'written' || raw === null) throw new Error(`Journal write failed for ${count} chunks: ${outcome}`)
      const parsed: unknown = JSON.parse(raw)
      if (typeof parsed !== 'object' || parsed === null || !('chunks' in parsed)
        || !Array.isArray(parsed.chunks) || parsed.chunks.length !== count) {
        throw new Error(`Journal contained the wrong number of chunks for ${count}`)
      }
      samples.push({ count, millis, characters: raw.length })
      localStorage.removeItem(key)
    }
  }
  return samples
}

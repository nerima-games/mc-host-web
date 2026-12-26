import { Context, Effect } from 'effect'
import { makeInMemoryStorage, StoragePort } from '@nerima-games/mc-save'

import { createChunkArchive } from '../apps/web/chunk-archive'
import { createHostFrameBoundary } from '../apps/web/entrypoints/host-frame'
import { createHostSaveState, createHostSessionSave } from '../apps/web/entrypoints/host-save-snapshot'
import { journalSnapshot } from '../test/fixtures/journal-snapshot'
import { chunk, sessionState } from '../test/fixtures/session-state'

type Sample = { count: number; trial: number; millis: number | null; characters: number | null; error: string | null }

export const measureJournalWrites = (): ReadonlyArray<Sample> => {
  const samples: Array<Sample> = []
  for (const count of [1, 25, 100]) {
    for (let trial = 0; trial < 3; trial += 1) {
      let millis: number | null = null
      let characters: number | null = null
      let errorText: string | null = null
      const sessionId = `journal-measure-${count}-${trial}`
      const key = `tsumiki-lands:unload-journal:${sessionId}`
      try {
        const state = sessionState(1)
        const archive = createChunkArchive()
        for (let index = 0; index < count; index += 1) archive.put('overworld', chunk(index, 0, 2))
        const saveState = createHostSaveState()
        const { frameBoundary } = createHostFrameBoundary()
        const storage = Effect.runSync(makeInMemoryStorage)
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
        millis = performance.now() - start
        const raw = localStorage.getItem(key)
        if (outcome !== 'written' || raw === null) throw new Error(`Journal write failed for ${count} chunks: ${outcome}`)
        characters = raw.length
        const parsed: unknown = JSON.parse(raw)
        if (typeof parsed !== 'object' || parsed === null || !('chunks' in parsed)
          || !Array.isArray(parsed.chunks) || parsed.chunks.length !== count) {
          throw new Error(`Journal contained the wrong number of chunks for ${count}`)
        }
      } catch (error: unknown) {
        errorText = String(error)
      } finally {
        try { localStorage.removeItem(key) } catch (error: unknown) {
          errorText = `${errorText === null ? '' : `${errorText}; `}cleanup: ${String(error)}`
        }
      }
      samples.push({ count, trial, millis, characters, error: errorText })
    }
  }
  return samples
}

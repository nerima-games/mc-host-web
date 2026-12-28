import { Context, Effect, Option } from 'effect'
import { describe, expect, it } from 'vitest'
import { makeInMemoryStorage, StoragePort } from '@nerima-games/mc-save'
import { createChunkArchive } from '../apps/web/chunk-archive'
import { createHostFrameBoundary } from '../apps/web/entrypoints/host-frame'
import { createHostSaveState, createHostSessionSave } from '../apps/web/entrypoints/host-save-snapshot'
import { journalSnapshot } from './fixtures/journal-snapshot'
import { sessionState } from './fixtures/session-state'

describe('pagehide during a save snapshot', () => {
  it('writes the journal when the snapshot exceeds the scheduler yield budget', async () => {
    const { frameBoundary } = createHostFrameBoundary()
    const values = new Map<string, string>()
    const state = createHostSaveState()
    const snapshot = journalSnapshot(sessionState(1), 2)
    const save = createHostSessionSave({
      archive: createChunkArchive(), onFailure: () => {}, dimensionContexts: () => [],
      currentGeneration: state.dirtyGeneration.get, savedGeneration: state.savedGeneration, frameBoundary,
      snapshot: () => ({ ...snapshot, containerStorage: Effect.andThen(
        Effect.forEach(Array.from({ length: 3000 }), () => Effect.void, { discard: true }), snapshot.containerStorage) }),
      sessionId: 'world', sessionMetadata: () => ({ name: 'World', mode: 'survival', difficulty: 'normal' }),
      storageContext: Context.make(StoragePort, Effect.runSync(makeInMemoryStorage)), runStorage: Effect.runPromise,
      baseRevision: undefined, loadedSession: false,
      journalStorage: () => ({
        getItem: (key: string) => values.get(key) ?? null,
        setItem: (key: string, value: string) => { values.set(key, value) },
        removeItem: (key: string) => { values.delete(key) },
      }) as Storage,
      journalPersistent: true, worldLockHeld: () => true, journalEnabled: () => true,
      finishFrame: () => {}, quit: { progress: () => {}, saving: () => false }, superseded: () => false,
    })
    save.startJournal()
    const saving = save.requestSave().catch(() => {})
    let hidden = false
    for (let turn = 0; turn < 50; turn += 1) {
      if (Option.isNone(Effect.runSync(frameBoundary.outsideFrameIfIdle(Effect.void)))) {
        save.pagehide()
        hidden = true
        break
      }
      await new Promise<void>((resolve) => setImmediate(resolve))
    }
    if (!hidden) save.pagehide()
    expect(values.size).toBe(1)
    await saving
  })
})

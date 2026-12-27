import { describe, expect, it, vi } from 'vitest'
import { Context, Deferred, Effect } from 'effect'
import { makeInMemoryStorage, StorageError, StoragePort } from '@nerima-games/mc-save'

import { createChunkArchive } from '../apps/web/chunk-archive'
import { createHostFrameBoundary } from '../apps/web/entrypoints/host-frame'
import { createHostSaveState, createHostSessionSave } from '../apps/web/entrypoints/host-save-snapshot'
import { chunk, sessionState } from './fixtures/session-state'
import { journalSnapshot } from './fixtures/journal-snapshot'

const fixture = (options: { readonly checkpoint?: boolean; readonly memory?: boolean; readonly worldLockHeld?: boolean; readonly duringCommit?: () => void; readonly beforeCommit?: () => Promise<void>; readonly failCommit?: boolean } = {}) => {
  const state = sessionState(1)
  const values = new Map<string, string>()
  const setItem = vi.fn((key: string, value: string) => { values.set(key, value) })
  const removeItem = vi.fn((key: string) => { values.delete(key) })
  const local = { getItem: (key: string) => values.get(key) ?? null, setItem, removeItem } as unknown as Storage
  const archive = createChunkArchive()
  archive.put('overworld', chunk(0, 0, 2))
  const saveState = createHostSaveState()
  const { frameBoundary } = createHostFrameBoundary()
  let enabled = true
  let superseded = false
  const finishFrame = vi.fn()
  const storage = Effect.runSync(makeInMemoryStorage)
  const save = createHostSessionSave({
    archive,
    onFailure: () => {},
    dimensionContexts: () => [],
    currentGeneration: saveState.dirtyGeneration.get,
    savedGeneration: saveState.savedGeneration,
    frameBoundary,
    snapshot: () => journalSnapshot(state, state.seed),
    sessionId: 'world',
    sessionMetadata: () => ({ name: 'World', mode: 'survival', difficulty: 'normal' }),
    storageContext: Context.make(StoragePort, {
      ...storage,
      commitBatch: (mutations) => options.failCommit === true
        ? Effect.fail(new StorageError({ operation: 'commitBatch', cause: 'test failure' }))
        : Effect.promise(() => options.beforeCommit?.() ?? Promise.resolve()).pipe(
          Effect.andThen(storage.commitBatch(mutations)),
          Effect.tap(() => Effect.sync(() => options.duringCommit?.())),
        ),
    }),
    runStorage: Effect.runPromise,
    baseRevision: undefined,
    loadedSession: options.checkpoint === true,
    journalStorage: () => local,
    journalPersistent: options.memory !== true,
    worldLockHeld: () => options.worldLockHeld ?? true,
    journalEnabled: () => enabled && options.memory !== true,
    finishFrame,
    quit: { progress: () => {}, saving: () => false },
    superseded: () => superseded,
  })
  return { save, values, setItem, removeItem, frameBoundary, finishFrame,
    disable: () => { enabled = false }, supersede: () => { superseded = true } }
}

describe('host unload journal', () => {
  it('keeps a persistent journal when a memory world is saved', async () => {
    const persistent = fixture()
    persistent.save.startJournal()
    expect(persistent.save.writeJournal()).toBe('written')
    const key = 'tsumiki-lands:unload-journal:world'
    const journal = persistent.values.get(key)
    expect(journal).toBeDefined()
    const memory = fixture({ memory: true })
    memory.values.set(key, journal!)
    await memory.save.requestSave()
    expect(memory.values.get(key)).toBe(journal)
    expect(memory.removeItem).not.toHaveBeenCalled()
  })

  it('keeps another tab’s journal when an unlocked save succeeds', async () => {
    let writeOtherJournal = () => {}
    const { save, values, removeItem } = fixture({ worldLockHeld: false, duringCommit: () => writeOtherJournal() })
    save.startJournal()
    expect(save.writeJournal()).toBe('written')
    const otherJournal = values.get('tsumiki-lands:unload-journal:world')
    writeOtherJournal = () => { values.set('tsumiki-lands:unload-journal:world', otherJournal!) }
    await save.requestSave()
    expect(values.get('tsumiki-lands:unload-journal:world')).toBe(otherJournal)
    expect(removeItem).not.toHaveBeenCalled()
  })

  it('writes before releasing and does not write after pagehide or discard', () => {
    const { save, values, setItem, finishFrame } = fixture()
    expect(save.writeJournal()).toBe('ignored')
    save.startJournal()
    expect(save.writeJournal()).toBe('written')
    expect(finishFrame).toHaveBeenCalledOnce()
    const stored = JSON.parse(values.get('tsumiki-lands:unload-journal:world') ?? 'null') as { follows: unknown; chunks: unknown[] }
    expect(stored.follows).toEqual([null])
    expect(stored.chunks).toHaveLength(1)
    save.pagehide()
    expect(setItem).toHaveBeenCalledTimes(2)
    expect(save.writeJournal()).toBe('ignored')
    save.discardJournal()
    expect(values.size).toBe(0)
    expect(save.writeJournal()).toBe('ignored')
  })

  it('returns failed for a checkpoint and for a storage quota failure', () => {
    const checkpoint = fixture({ checkpoint: true })
    checkpoint.save.startJournal()
    expect(checkpoint.save.writeJournal()).toBe('failed')
    expect(checkpoint.setItem).not.toHaveBeenCalled()
    const full = fixture()
    full.save.startJournal()
    full.setItem.mockImplementation(() => { throw new Error('quota') })
    expect(full.save.writeJournal()).toBe('failed')
  })

  it('does not write after exporting a checkpoint before the first successful save', async () => {
    const checkpoint = fixture({ checkpoint: true })
    checkpoint.save.startJournal()
    await checkpoint.save.capture()
    expect(checkpoint.save.writeJournal()).toBe('failed')
    expect(checkpoint.setItem).not.toHaveBeenCalled()
    await checkpoint.save.requestSave()
    expect(checkpoint.save.writeJournal()).toBe('written')
  })

  it('does not write while the first checkpoint save is in flight', async () => {
    let entered = () => {}
    let release = () => {}
    const started = new Promise<void>((resolve) => { entered = resolve })
    const blocked = new Promise<void>((resolve) => { release = resolve })
    const checkpoint = fixture({ checkpoint: true, beforeCommit: async () => { entered(); await blocked } })
    checkpoint.save.startJournal()
    const saving = checkpoint.save.requestSave()
    await started
    try {
      expect(checkpoint.save.writeJournal()).toBe('failed')
      expect(checkpoint.setItem).not.toHaveBeenCalled()
    } finally {
      release()
      await saving
    }
    expect(checkpoint.save.writeJournal()).toBe('written')
  })

  it('does not write after a checkpoint save fails', async () => {
    const checkpoint = fixture({ checkpoint: true, failCommit: true })
    checkpoint.save.startJournal()
    await expect(checkpoint.save.requestSave()).rejects.toBeDefined()
    expect(checkpoint.save.writeJournal()).toBe('failed')
    expect(checkpoint.setItem).not.toHaveBeenCalled()
  })

  it('does not recreate a discarded journal on pagehide', () => {
    const { save, values, setItem } = fixture()
    save.startJournal()
    expect(save.writeJournal()).toBe('written')
    save.discardJournal()
    expect(values.size).toBe(0)
    save.pagehide()
    expect(setItem).toHaveBeenCalledOnce()
    expect(values.size).toBe(0)
  })

  it('does not write for a crashed, superseded, or memory page', () => {
    const crashed = fixture()
    crashed.save.startJournal()
    crashed.disable()
    expect(crashed.save.writeJournal()).toBe('ignored')
    const stale = fixture()
    stale.save.startJournal()
    stale.supersede()
    expect(stale.save.writeJournal()).toBe('ignored')
    const memory = fixture({ memory: true })
    memory.save.startJournal()
    memory.save.discardJournal()
    expect(memory.removeItem).not.toHaveBeenCalled()
  })

  it('reports failure for an unsaved checkpoint even when the frame lock is held', async () => {
    const { save, frameBoundary, setItem } = fixture({ checkpoint: true })
    const entered = Effect.runSync(Deferred.make<void>())
    const release = Effect.runSync(Deferred.make<void>())
    const frame = Effect.runPromise(frameBoundary.frame(Effect.gen(function* () {
      yield* Deferred.succeed(entered, undefined)
      yield* Deferred.await(release)
    })))
    await Effect.runPromise(Deferred.await(entered))
    save.startJournal()
    try {
      expect(save.writeJournal()).toBe('failed')
      expect(setItem).not.toHaveBeenCalled()
    } finally {
      Effect.runSync(Deferred.succeed(release, undefined))
      await frame
    }
  })

  it('reserves one write until the frame lock becomes available', async () => {
    const { save, frameBoundary, setItem } = fixture()
    const entered = Effect.runSync(Deferred.make<void>())
    const release = Effect.runSync(Deferred.make<void>())
    const frame = Effect.runPromise(frameBoundary.frame(Effect.gen(function* () {
      yield* Deferred.succeed(entered, undefined)
      yield* Deferred.await(release)
    })))
    await Effect.runPromise(Deferred.await(entered))
    save.startJournal()
    expect(save.writeJournal()).toBe('reserved')
    expect(save.writeJournal()).toBe('reserved')
    expect(setItem).not.toHaveBeenCalled()
    Effect.runSync(Deferred.succeed(release, undefined))
    await frame
    await vi.waitFor(() => expect(setItem).toHaveBeenCalledOnce())
  })
})

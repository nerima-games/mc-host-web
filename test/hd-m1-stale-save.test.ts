import { Context, Effect, Option } from 'effect'
import { describe, expect, it, vi } from 'vitest'
import { makeInMemoryStorage, StoragePort } from '@nerima-games/mc-save'

import { createChunkArchive } from '../apps/web/chunk-archive'
import { createHostFrameBoundary } from '../apps/web/entrypoints/host-frame'
import { createHostSaveState, createHostSessionSave } from '../apps/web/entrypoints/host-save-snapshot'
import { createHostWorldVisit } from '../apps/web/entrypoints/host-world-visit'
import { deleteSession, openSession, saveSession } from '../apps/web/session-persistence'
import { adoptUnloadJournal } from '../apps/web/unload-journal'
import { dimensionChunk, sessionState } from './fixtures/session-state'
import { journalSnapshot } from './fixtures/journal-snapshot'
import { createPlayerUiRuntimeHarness } from './helpers/player-ui-runtime-harness'

const metadata = { name: 'World', mode: 'survival', difficulty: 'normal' } as const

const leave = async (afterAdoption: (storage: Context.Context<StoragePort>) => Promise<unknown>) => {
  const storage = Effect.runSync(makeInMemoryStorage)
  const direct = Context.make(StoragePort, storage)
  const run = <A, E>(effect: Effect.Effect<A, E, StoragePort>) => Effect.runPromise(Effect.provide(effect, direct))
  await run(saveSession({ sessionId: 'world', revision: 'base', metadata, state: sessionState(1), chunks: [dimensionChunk('overworld', 0, 0, 1)] }))

  const values = new Map<string, string>()
  const local = {
    get length() { return values.size },
    key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
    removeItem: (key: string) => { values.delete(key) },
  } as unknown as Storage

  let held = true
  let released = false
  const page = new EventTarget()
  const visit = createHostWorldVisit({
    window: { addEventListener: page.addEventListener.bind(page), removeEventListener: page.removeEventListener.bind(page), location: { reload: () => {} } as unknown as Location },
    sessionId: 'world',
    releaseWorld: async () => { held = false; released = true },
  })
  let resume = () => {}
  const frozen = new Promise<void>((resolve) => { resume = resolve })
  let reading = () => {}
  const started = new Promise<void>((resolve) => { reading = resolve })
  const archive = createChunkArchive()
  const saveState = createHostSaveState()
  const onFailure = vi.fn()
  const save = createHostSessionSave({
    archive,
    onFailure,
    dimensionContexts: () => [],
    currentGeneration: saveState.dirtyGeneration.get,
    savedGeneration: saveState.savedGeneration,
    frameBoundary: createHostFrameBoundary().frameBoundary,
    snapshot: () => journalSnapshot(sessionState(2), 2),
    sessionId: 'world',
    sessionMetadata: () => metadata,
    storageContext: Context.make(StoragePort, {
      ...storage,
      get: (key) => Effect.promise(() => { reading(); return frozen }).pipe(Effect.andThen(storage.get(key))),
    }),
    runStorage: Effect.runPromise,
    baseRevision: 'base',
    loadedSession: true,
    journalStorage: () => local,
    journalPersistent: true,
    worldLockHeld: () => held,
    journalEnabled: () => true,
    finishFrame: () => {},
    quit: { progress: () => {}, saving: () => false },
    superseded: visit.superseded,
  })
  archive.put('overworld', dimensionChunk('overworld', 0, 0, 2).chunk)
  save.startJournal()
  visit.beforeRelease(save.pagehide)
  visit.drainWith(save.quiesce)
  let settled = false
  let rejected = false
  void save.requestSave().catch(() => { rejected = true }).finally(() => { settled = true })
  await started
  page.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: false }))
  expect(released).toBe(false)
  resume()
  await vi.waitFor(() => expect(settled).toBe(true))
  await vi.waitFor(() => expect(released).toBe(true))
  expect(rejected).toBe(true)
  await run(adoptUnloadJournal(() => local, 'world', () => true))
  const adopted = Option.getOrThrow(await run(openSession('world')))
  expect(adopted.head.state.seed).toBe(2)
  await afterAdoption(direct)
  await expect(save.requestSave()).rejects.toThrow('the page gave the world up')
  const ui = createPlayerUiRuntimeHarness({ saveSession: save.requestSave })
  ui.runtime.markSessionDirty()
  await expect(ui.runtime.requestFlush()).rejects.toThrow('the page gave the world up')
  expect(onFailure).not.toHaveBeenCalled()
  return Option.map(await run(openSession('world')), ({ head }) => ({ revision: head.revision, seed: head.state.seed }))
}

const playOn = (storage: Context.Context<StoragePort>) => Effect.runPromise(Effect.provide(
  saveSession({ sessionId: 'world', revision: 'newer', metadata, state: sessionState(3), chunks: [dimensionChunk('overworld', 0, 0, 3)] }), storage))
const remove = (storage: Context.Context<StoragePort>) => Effect.runPromise(Effect.provide(deleteSession('world'), storage))

describe('a save that resumes after the world was given up', () => {
  it('commits an accepted save while disposal waits without pagehide', async () => {
    const storage = Effect.runSync(makeInMemoryStorage)
    const direct = Context.make(StoragePort, storage)
    await Effect.runPromise(Effect.provide(saveSession({ sessionId: 'world', revision: 'base', metadata, state: sessionState(1), chunks: [] }), direct))
    let resume = (): void => {}
    const blocked = new Promise<void>((resolve) => { resume = resolve })
    let notify = (): void => {}
    const started = new Promise<void>((resolve) => { notify = resolve })
    const page = new EventTarget()
    const releaseWorld = vi.fn(async () => {})
    const visit = createHostWorldVisit({
      window: { addEventListener: page.addEventListener.bind(page), removeEventListener: page.removeEventListener.bind(page), location: { reload: () => {} } as unknown as Location },
      sessionId: 'world', releaseWorld,
    })
    const state = createHostSaveState()
    const save = createHostSessionSave({
      archive: createChunkArchive(), onFailure: vi.fn(), dimensionContexts: () => [],
      currentGeneration: state.dirtyGeneration.get, savedGeneration: state.savedGeneration,
      frameBoundary: createHostFrameBoundary().frameBoundary, snapshot: () => journalSnapshot(sessionState(2), 2),
      sessionId: 'world', sessionMetadata: () => metadata,
      storageContext: Context.make(StoragePort, {
        ...storage, get: (key) => Effect.promise(() => { notify(); return blocked }).pipe(Effect.andThen(storage.get(key))),
      }),
      runStorage: Effect.runPromise, baseRevision: 'base', loadedSession: true,
      journalStorage: () => ({} as Storage), journalPersistent: false, worldLockHeld: () => true,
      journalEnabled: () => true, finishFrame: () => {}, quit: { progress: () => {}, saving: () => false },
      superseded: visit.superseded,
    })
    visit.drainWith(save.quiesce)
    const saving = save.requestSave()
    await started
    const closing = visit.dispose()
    expect(visit.superseded()).toBe(false)
    expect(releaseWorld).not.toHaveBeenCalled()
    resume()
    await saving
    await closing
    expect(Option.getOrThrow(await Effect.runPromise(Effect.provide(openSession('world'), direct))).head.state.seed).toBe(2)
    expect(releaseWorld).toHaveBeenCalledOnce()
  })
  it('keeps what the next page saved', async () => {
    expect(await leave(playOn)).toEqual(Option.some({ revision: 'newer', seed: 3 }))
  })
  it('does not bring a deleted world back', async () => {
    expect(await leave(remove)).toEqual(Option.none())
  })
})

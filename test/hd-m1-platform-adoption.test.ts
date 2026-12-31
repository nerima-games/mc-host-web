import { Context, Effect, Exit, Option, Scope } from 'effect'
import { makeInMemoryStorage, StoragePort, loadWorldIndexEntry, type StorageService } from '@nerima-games/mc-save'
import { WorldId } from '@nerima-games/mc-kernel'
import { afterEach, expect, it, vi } from 'vitest'

import { createHostSavedWorlds } from '../apps/web/entrypoints/host-saved-worlds'
import { createHostWorldVisit } from '../apps/web/entrypoints/host-world-visit'
import { makePlatformAdapters } from '../apps/web/platform-adapters'
import { openSession, sealSessionJournal } from '../apps/web/session-persistence'
import { adoptUnloadJournal, writeUnloadJournal } from '../apps/web/unload-journal'
import { dimensionChunk, sessionState } from './fixtures/session-state'

const fixture = vi.hoisted(() => ({ storage: undefined as unknown as StorageService }))

vi.mock('../apps/web/host-storage', async () => {
  const { Layer } = await import('effect')
  const { StoragePort } = await import('@nerima-games/mc-save')
  return { hostStorageLayer: () => Layer.succeed(StoragePort, fixture.storage) }
})
vi.mock('../apps/web/settings', async () => {
  const { Effect } = await import('effect')
  return { loadPlayerSettingsForSession: () => Effect.succeed({ settings: {}, failure: undefined }) }
})
vi.mock('../apps/web/entrypoints/host-audio-runtime', () => ({ makeHostAudioRuntime: () => ({ audioBackend: {}, audio: { close: async () => {} } }) }))

afterEach(() => { vi.unstubAllGlobals() })

it('does not restore a deleted world when platform adoption resumes after pagehide', async () => {
  const storage = Effect.runSync(makeInMemoryStorage)
  const direct = Context.make(StoragePort, storage)
  const values = new Map<string, string>()
  const local = {
    get length() { return values.size }, key: (index: number) => [...values.keys()][index] ?? null,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
    removeItem: (key: string) => { values.delete(key) }, clear: () => values.clear(),
  } satisfies Storage
  const sealed = Effect.runSync(sealSessionJournal({
    sessionId: 'world', revision: 'journal',
    metadata: { name: 'World', mode: 'survival', difficulty: 'normal' },
    state: sessionState(2), chunks: [dimensionChunk('overworld', 0, 0, 2)],
  }))
  expect(writeUnloadJournal(() => local, 'world', { version: 1, revision: 'journal', follows: [null], ...sealed })).toBe(true)

  let resume = () => {}
  const blocked = new Promise<void>((resolve) => { resume = resolve })
  const entered = vi.fn()
  let first = true
  fixture.storage = { ...storage, get: (key) => {
    if (!first) return storage.get(key)
    first = false
    return Effect.promise(() => { entered(); return blocked }).pipe(Effect.andThen(storage.get(key)))
  } }
  let held = true
  const page = new EventTarget()
  const visit = createHostWorldVisit({
    window: { addEventListener: page.addEventListener.bind(page), removeEventListener: page.removeEventListener.bind(page), location: { reload: () => {} } as Location },
    sessionId: 'world', releaseWorld: async () => { held = false },
  })
  vi.stubGlobal('window', { location: { search: '?session=world' }, localStorage: local })
  const scope = Effect.runSync(Scope.make())
  let adapterFailure: unknown
  const oldPage = makePlatformAdapters({
    updateUrl: () => {},
    beginCaptureClick: () => undefined,
    scope,
    addFinalizer: (finalizer) => Effect.runSync(Scope.addFinalizer(scope, finalizer)),
    addAsyncFinalizer: (finalizer) => Effect.runPromise(Scope.addFinalizer(scope, finalizer)),
    search: '?session=world',
    storage: { kind: 'indexeddb', factory: {} as IDBFactory },
    worldLockHeld: () => held && !visit.superseded(), adoptionStorage: visit.adoptionStorage,
    route: { kind: 'load', sessionId: 'world' },
    canvas: { setAttribute: () => {} } as unknown as HTMLCanvasElement,
    touchControls: [], allowsPointerLock: () => false, uiModalOpen: () => false,
    pointer: {} as unknown as Parameters<typeof makePlatformAdapters>[0]['pointer'],
  }).then(() => false, (error: unknown) => { adapterFailure = error; return true })

  await vi.waitFor(() => expect(entered, `adoption head read started; boot failure: ${String(adapterFailure)}`).toHaveBeenCalledOnce())
  page.dispatchEvent(new Event('pagehide'))
  expect(held).toBe(false)
  await Effect.runPromise(Effect.provide(adoptUnloadJournal(() => local, 'world', () => true), direct))
  expect(Option.isSome(await Effect.runPromise(Effect.provide(openSession('world'), direct)))).toBe(true)
  expect(Option.isSome(await Effect.runPromise(Effect.provide(loadWorldIndexEntry(WorldId('world')), direct)))).toBe(true)
  await createHostSavedWorlds(direct, () => local).remove('world')
  expect(Option.isNone(await Effect.runPromise(Effect.provide(openSession('world'), direct)))).toBe(true)
  resume()
  expect(await oldPage).toBe(true)
  expect(Option.isNone(await Effect.runPromise(Effect.provide(openSession('world'), direct)))).toBe(true)
  expect(Option.isNone(await Effect.runPromise(Effect.provide(loadWorldIndexEntry(WorldId('world')), direct)))).toBe(true)
  await Effect.runPromise(Scope.close(scope, Exit.void))
})

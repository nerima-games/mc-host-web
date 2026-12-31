import { Context, Effect, Fiber, Option, Result } from 'effect'
import { makeInMemoryStorage, SaveKey, StorageError, StoragePort, loadWorldIndexEntry, worldIndexKey } from '@nerima-games/mc-save'
import { WorldId } from '@nerima-games/mc-kernel'
import { describe, expect, it } from 'vitest'

import { createHostSavedWorlds } from '../apps/web/entrypoints/host-saved-worlds'
import { createHostWorldVisit } from '../apps/web/entrypoints/host-world-visit'
import { openSession, sealSessionJournal } from '../apps/web/session-persistence'
import { adoptUnloadJournal, writeUnloadJournal } from '../apps/web/unload-journal'
import { dimensionChunk, sessionState } from './fixtures/session-state'

describe('journal adoption interrupted by pagehide', () => {
  it.each([
    ['commitBatch', false], ['commitBatch', true], ['put', false], ['put', true], ['remove', false], ['remove', true],
  ] as const)('holds the lock across dispose during %s (failure: %s)', async (method, failure) => {
    const storage = Effect.runSync(makeInMemoryStorage)
    let resume = (): void => {}
    const blocked = new Promise<void>((resolve) => { resume = resolve })
    let notify = (): void => {}
    const entered = new Promise<void>((resolve) => { notify = resolve })
    const wait = Effect.promise(() => { notify(); return blocked }).pipe(Effect.andThen(
      failure ? Effect.fail(new StorageError({ operation: method, cause: 'failed' })) : Effect.void,
    ))
    const delayed = { ...storage, commitBatch: () => wait, put: () => wait, remove: () => wait }
    let releases = 0
    const page = new EventTarget()
    const visit = createHostWorldVisit({
      window: { addEventListener: page.addEventListener.bind(page), removeEventListener: page.removeEventListener.bind(page), location: { reload: () => {} } as Location },
      sessionId: 'world', releaseWorld: async () => { releases += 1 },
    })
    const guarded = visit.adoptionStorage(delayed)
    const sealed = Effect.runSync(sealSessionJournal({
      sessionId: 'world', revision: 'journal',
      metadata: { name: 'World', mode: 'survival', difficulty: 'normal' },
      state: sessionState(2), chunks: [],
    }))
    const write = method === 'commitBatch' ? guarded.commitBatch([])
      : method === 'put' ? guarded.put(SaveKey('key'), sealed.head) : guarded.remove(SaveKey('key'))
    const running = Effect.runPromise(write).then(() => false, () => true)
    await entered
    const disposing = visit.dispose()
    page.dispatchEvent(new Event('pagehide'))
    expect(releases).toBe(0)
    expect(Result.isFailure(await Effect.runPromise(guarded.commitBatch([]).pipe(Effect.result)))).toBe(true)
    resume()
    expect(await running).toBe(failure)
    await disposing
    expect(releases).toBe(1)
  })

  it('holds the lock across dispose when an adoption write fiber is interrupted', async () => {
    const storage = Effect.runSync(makeInMemoryStorage)
    let resume = (): void => {}
    const blocked = new Promise<void>((resolve) => { resume = resolve })
    let notify = (): void => {}
    const entered = new Promise<void>((resolve) => { notify = resolve })
    const delayed = { ...storage, commitBatch: () => Effect.promise(() => { notify(); return blocked }) }
    let releases = 0
    const page = new EventTarget()
    const visit = createHostWorldVisit({
      window: { addEventListener: page.addEventListener.bind(page), removeEventListener: page.removeEventListener.bind(page), location: { reload: () => {} } as Location },
      sessionId: 'world', releaseWorld: async () => { releases += 1 },
    })
    const fiber = Effect.runFork(visit.adoptionStorage(delayed).commitBatch([]))
    await entered
    const disposing = visit.dispose()
    page.dispatchEvent(new Event('pagehide'))
    const interrupted = Effect.runPromise(Fiber.interrupt(fiber))
    expect(releases).toBe(0)
    resume()
    await interrupted
    await disposing
    expect(releases).toBe(1)
  })

  it('does not restore a world deleted after lock release', async () => {
    const storage = Effect.runSync(makeInMemoryStorage)
    const direct = Context.make(StoragePort, storage)
    const values = new Map<string, string>()
    const local = {
      get length() { return values.size },
      key: (index: number) => [...values.keys()][index] ?? null,
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value) },
      removeItem: (key: string) => { values.delete(key) },
      clear: () => values.clear(),
    } satisfies Storage
    const sealed = Effect.runSync(sealSessionJournal({
      sessionId: 'world', revision: 'journal',
      metadata: { name: 'World', mode: 'survival', difficulty: 'normal' },
      state: sessionState(2), chunks: [dimensionChunk('overworld', 0, 0, 2)],
    }))
    expect(writeUnloadJournal(() => local, 'world', { version: 1, revision: 'journal', follows: [null], ...sealed })).toBe(true)

    let resume = () => {}
    const blocked = new Promise<void>((resolve) => { resume = resolve })
    let notify = () => {}
    const entered = new Promise<void>((resolve) => { notify = resolve })
    let first = true
    const delayed = {
      ...storage,
      get: (key: Parameters<typeof storage.get>[0]) => {
        if (!first) return storage.get(key)
        first = false
        return Effect.promise(() => { notify(); return blocked }).pipe(Effect.andThen(storage.get(key)))
      },
    }
    let held = true
    const page = new EventTarget()
    const visit = createHostWorldVisit({
      window: { addEventListener: page.addEventListener.bind(page), removeEventListener: page.removeEventListener.bind(page), location: { reload: () => {} } as Location },
      sessionId: 'world', releaseWorld: async () => { held = false },
    })
    const oldAdoption = Effect.runPromise(adoptUnloadJournal(() => local, 'world', () => held && !visit.superseded())
      .pipe(Effect.provideService(StoragePort, visit.adoptionStorage(delayed)))).then(() => false, () => true)
    await entered
    page.dispatchEvent(new Event('pagehide'))
    expect(held).toBe(false)

    await Effect.runPromise(Effect.provide(adoptUnloadJournal(() => local, 'world', () => true), direct))
    expect(Option.isSome(await Effect.runPromise(Effect.provide(openSession('world'), direct)))).toBe(true)
    await createHostSavedWorlds(direct, () => local).remove('world')
    expect(Option.isNone(await Effect.runPromise(Effect.provide(openSession('world'), direct)))).toBe(true)

    resume()
    expect(await oldAdoption).toBe(true)
    expect(Option.isNone(await Effect.runPromise(Effect.provide(openSession('world'), direct)))).toBe(true)
    expect(Option.isNone(await Effect.runPromise(Effect.provide(loadWorldIndexEntry(WorldId('world')), direct)))).toBe(true)
  })

  it.each(['commitBatch', 'put', 'remove'] as const)('holds the lock until an in-flight %s settles', async (method) => {
    for (const failure of [false, true]) {
      const storage = Effect.runSync(makeInMemoryStorage)
      const sealed = Effect.runSync(sealSessionJournal({
        sessionId: 'world', revision: 'journal',
        metadata: { name: 'World', mode: 'survival', difficulty: 'normal' },
        state: sessionState(2), chunks: [],
      }))
      let resume = () => {}
      const blocked = new Promise<void>((resolve) => { resume = resolve })
      let notify = () => {}
      const entered = new Promise<void>((resolve) => { notify = resolve })
      const wait = Effect.promise(() => { notify(); return blocked }).pipe(Effect.andThen(
        failure ? Effect.fail(new StorageError({ operation: method, cause: 'failed' })) : Effect.void,
      ))
      const delayed = { ...storage, commitBatch: () => wait, put: () => wait, remove: () => wait }
      let releases = 0
      const page = new EventTarget()
      const visit = createHostWorldVisit({
        window: { addEventListener: page.addEventListener.bind(page), removeEventListener: page.removeEventListener.bind(page), location: { reload: () => {} } as Location },
        sessionId: 'world', releaseWorld: async () => { releases += 1 },
      })
      const guarded = visit.adoptionStorage(delayed)
      const write = method === 'commitBatch' ? guarded.commitBatch([])
        : method === 'put' ? guarded.put(SaveKey('key'), sealed.head) : guarded.remove(SaveKey('key'))
      const running = Effect.runPromise(write)
        .then(() => false, () => true)
      await entered
      page.dispatchEvent(new Event('pagehide'))
      expect(releases).toBe(0)
      expect(await Effect.runPromise(guarded.commitBatch([]).pipe(Effect.result))).toMatchObject({ _tag: 'Failure' })
      resume()
      expect(await running).toBe(failure)
      expect(releases).toBe(1)
    }
  })

  it('waits for the underlying write when its fiber is interrupted', async () => {
    const storage = Effect.runSync(makeInMemoryStorage)
    let resume = () => {}
    const blocked = new Promise<void>((resolve) => { resume = resolve })
    let notify = () => {}
    const entered = new Promise<void>((resolve) => { notify = resolve })
    const delayed = { ...storage, commitBatch: () => Effect.promise(() => { notify(); return blocked }) }
    let releases = 0
    const page = new EventTarget()
    const visit = createHostWorldVisit({
      window: { addEventListener: page.addEventListener.bind(page), removeEventListener: page.removeEventListener.bind(page), location: { reload: () => {} } as Location },
      sessionId: 'world', releaseWorld: async () => { releases += 1 },
    })
    const fiber = Effect.runFork(visit.adoptionStorage(delayed).commitBatch([]))
    await entered
    page.dispatchEvent(new Event('pagehide'))
    const interrupted = Effect.runPromise(Fiber.interrupt(fiber))
    expect(releases).toBe(0)
    resume()
    await interrupted
    expect(releases).toBe(1)
  })

  it('releases and blocks later writes when the pagehide callback throws', async () => {
    const storage = Effect.runSync(makeInMemoryStorage)
    let hide = (): void => {}
    let releases = 0
    const visit = createHostWorldVisit({
      window: {
        addEventListener: ((type: string, listener: EventListener) => {
          if (type === 'pagehide') hide = () => listener(new Event('pagehide'))
        }) as Window['addEventListener'],
        removeEventListener: (() => {}) as Window['removeEventListener'],
        location: { reload: () => {} } as Location,
      },
      sessionId: 'world', releaseWorld: async () => { releases += 1 },
    })
    visit.beforeRelease(() => { throw new Error('callback failed') })
    expect(hide).toThrow('callback failed')
    expect(visit.superseded()).toBe(true)
    expect(releases).toBe(1)
    expect(Result.isFailure(await Effect.runPromise(visit.adoptionStorage(storage).commitBatch([]).pipe(Effect.result)))).toBe(true)
  })

  it.each([
    ['head', false], ['head', true], ['index', false], ['index', true],
  ] as const)('holds the lock while the %s batch settles (failure: %s)', async (target, failure) => {
    const storage = Effect.runSync(makeInMemoryStorage)
    const direct = Context.make(StoragePort, storage)
    const values = new Map<string, string>()
    const local = {
      get length() { return values.size }, key: (i: number) => [...values.keys()][i] ?? null,
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => { values.set(key, value) },
      removeItem: (key: string) => { values.delete(key) }, clear: () => values.clear(),
    } satisfies Storage
    const sealed = Effect.runSync(sealSessionJournal({
      sessionId: 'world', revision: 'journal',
      metadata: { name: 'World', mode: 'survival', difficulty: 'normal' },
      state: sessionState(2), chunks: [],
    }))
    writeUnloadJournal(() => local, 'world', { version: 1, revision: 'journal', follows: [null], ...sealed })
    const indexKey = Result.getOrThrow(worldIndexKey(WorldId('world')))
    let resume = () => {}
    const blocked = new Promise<void>((resolve) => { resume = resolve })
    let notify = () => {}
    const entered = new Promise<void>((resolve) => { notify = resolve })
    const delayed = { ...storage, commitBatch: (mutations: Parameters<typeof storage.commitBatch>[0]) => {
      const isIndex = mutations.some(({ key }) => key === indexKey)
      if (isIndex !== (target === 'index')) return storage.commitBatch(mutations)
      return Effect.promise(() => { notify(); return blocked }).pipe(Effect.andThen(
        failure ? Effect.fail(new StorageError({ operation: 'commitBatch', cause: 'write failed' })) : storage.commitBatch(mutations),
      ))
    } }
    let held = true
    const page = new EventTarget()
    const visit = createHostWorldVisit({
      window: { addEventListener: page.addEventListener.bind(page), removeEventListener: page.removeEventListener.bind(page), location: { reload: () => {} } as Location },
      sessionId: 'world', releaseWorld: async () => { held = false },
    })
    const adoption = Effect.runPromise(adoptUnloadJournal(() => local, 'world', () => held && !visit.superseded())
      .pipe(Effect.provideService(StoragePort, visit.adoptionStorage(delayed)), Effect.result))
    await entered
    page.dispatchEvent(new Event('pagehide'))
    expect(held).toBe(true)
    resume()
    const outcome = await adoption
    expect(Result.isFailure(outcome)).toBe(failure || target === 'head')
    if (target === 'head' && !failure && Result.isFailure(outcome)) {
      expect(outcome.failure).toBeInstanceOf(StorageError)
      expect(outcome.failure.cause).toBe('the page gave the world up to other tabs')
      expect(Option.isSome(await Effect.runPromise(Effect.provide(openSession('world'), direct)))).toBe(true)
      expect(Option.isNone(await Effect.runPromise(Effect.provide(loadWorldIndexEntry(WorldId('world')), direct)))).toBe(true)
    }
    expect(held).toBe(false)
    expect(local.length).toBe(1)
    await Effect.runPromise(Effect.provide(adoptUnloadJournal(() => local, 'world', () => true), direct))
    expect(local.length).toBe(0)
    expect(Option.isSome(await Effect.runPromise(Effect.provide(openSession('world'), direct)))).toBe(true)
    expect(Option.isSome(await Effect.runPromise(Effect.provide(loadWorldIndexEntry(WorldId('world')), direct)))).toBe(true)
    await createHostSavedWorlds(direct, () => local).remove('world')
    await Effect.runPromise(Effect.provide(adoptUnloadJournal(() => local, 'world', () => true), direct))
    expect(Option.isNone(await Effect.runPromise(Effect.provide(openSession('world'), direct)))).toBe(true)
    expect(Option.isNone(await Effect.runPromise(Effect.provide(loadWorldIndexEntry(WorldId('world')), direct)))).toBe(true)
  })
})

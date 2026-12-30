import { Context, Effect, Fiber, Option } from 'effect'
import { makeInMemoryStorage, SaveKey, StorageError, StoragePort, loadWorldIndexEntry } from '@nerima-games/mc-save'
import { WorldId } from '@nerima-games/mc-kernel'
import { describe, expect, it } from 'vitest'

import { createHostSavedWorlds } from '../apps/web/entrypoints/host-saved-worlds'
import { createHostWorldVisit } from '../apps/web/entrypoints/host-world-visit'
import { openSession, sealSessionJournal } from '../apps/web/session-persistence'
import { adoptUnloadJournal, writeUnloadJournal } from '../apps/web/unload-journal'
import { dimensionChunk, sessionState } from './fixtures/session-state'

describe('journal adoption interrupted by pagehide', () => {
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
      window: { addEventListener: page.addEventListener.bind(page), location: { reload: () => {} } as Location },
      sessionId: 'world', releaseWorld: () => { held = false },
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

  it.each(['commitBatch', 'put'] as const)('holds the lock until an in-flight %s settles', async (method) => {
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
      const delayed = { ...storage, commitBatch: () => wait, put: () => wait }
      let releases = 0
      const page = new EventTarget()
      const visit = createHostWorldVisit({
        window: { addEventListener: page.addEventListener.bind(page), location: { reload: () => {} } as Location },
        sessionId: 'world', releaseWorld: () => { releases += 1 },
      })
      const guarded = visit.adoptionStorage(delayed)
      const running = Effect.runPromise(method === 'commitBatch' ? guarded.commitBatch([]) : guarded.put(SaveKey('key'), sealed.head))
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
      window: { addEventListener: page.addEventListener.bind(page), location: { reload: () => {} } as Location },
      sessionId: 'world', releaseWorld: () => { releases += 1 },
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
})

import { Context, Effect, Option } from 'effect'
import { makeInMemoryStorage, StoragePort } from '@nerima-games/mc-save'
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
    createHostWorldVisit({
      window: { addEventListener: page.addEventListener.bind(page), location: { reload: () => {} } as Location },
      sessionId: 'world', releaseWorld: () => { held = false },
    })
    const oldAdoption = Effect.runPromise(adoptUnloadJournal(() => local, 'world', () => held)
      .pipe(Effect.provideService(StoragePort, delayed)))
    await entered
    page.dispatchEvent(new Event('pagehide'))
    expect(held).toBe(false)

    await Effect.runPromise(Effect.provide(adoptUnloadJournal(() => local, 'world', () => true), direct))
    expect(Option.isSome(await Effect.runPromise(Effect.provide(openSession('world'), direct)))).toBe(true)
    await createHostSavedWorlds(direct, () => local).remove('world')
    expect(Option.isNone(await Effect.runPromise(Effect.provide(openSession('world'), direct)))).toBe(true)

    resume()
    await oldAdoption
    expect(Option.isNone(await Effect.runPromise(Effect.provide(openSession('world'), direct)))).toBe(true)
  })
})

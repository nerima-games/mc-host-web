import { WorldId } from '@nerima-games/mc-kernel'
import { loadWorldIndexEntry, makeInMemoryStorage, StoragePort, type StorageService } from '@nerima-games/mc-save'
import { Context, Effect, Option } from 'effect'
import { describe, expect, it, vi } from 'vitest'

import { createHostWorldVisit } from '../apps/web/entrypoints/host-world-visit'

const metadata = { name: 'World', mode: 'survival', difficulty: 'normal' } as const

const makeVisit = (times: ReadonlyArray<number>) => {
  const port = Effect.runSync(makeInMemoryStorage)
  const storage = Context.make(StoragePort, port)
  const remaining = [...times]
  const visit = createHostWorldVisit({
    window: { addEventListener: vi.fn(), navigator: {} as Navigator },
    sessionId: 'a',
    now: () => remaining.shift() ?? 0,
  })
  const read = () => Effect.runPromise(Effect.provide(loadWorldIndexEntry(WorldId('a')), storage))
  return { visit, storage, read }
}

describe('host world visit', () => {
  it('leaves a started visit unfinished until everything is saved', async () => {
    const { visit, storage, read } = makeVisit([1_000, 4_000])
    visit.begin(metadata, storage)
    await vi.waitFor(async () => expect(Option.getOrThrow(await read()).teardownComplete).toBe(false))
    await visit.finish()
    expect(Option.getOrThrow(await read())).toMatchObject({ teardownComplete: true, playTimeMs: 3_000 })
  })

  it('counts the time once when leaving takes two attempts', async () => {
    const { visit, storage, read } = makeVisit([1_000, 4_000, 6_000])
    visit.begin(metadata, storage)
    await visit.finish()
    await visit.finish()
    expect(Option.getOrThrow(await read()).playTimeMs).toBe(5_000)
  })

  it('records nothing for a world the player never entered', async () => {
    const { visit, read } = makeVisit([1_000])
    await visit.finish()
    expect(Option.isNone(await read())).toBe(true)
  })

  it('lets the player leave when the record cannot be written', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { visit } = makeVisit([1_000, 2_000])
    const broken = Context.make(StoragePort, new Proxy({} as StorageService, {
      get: () => { throw new Error('storage denied') },
    }))
    visit.begin(metadata, broken)
    await expect(visit.finish()).resolves.toBeUndefined()
    expect(error).toHaveBeenCalled()
    error.mockRestore()
  })
})

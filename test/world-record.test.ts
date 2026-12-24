import { WorldId } from '@nerima-games/mc-kernel'
import { loadWorldIndexEntry, makeInMemoryStorage, StoragePort } from '@nerima-games/mc-save'
import { Effect, Option } from 'effect'
import { describe, expect, it } from 'vitest'

import {
  closeWorldRecord,
  listWorldRecords,
  openWorldRecord,
  removeWorldRecord,
  worldListItems,
  type ListedSession,
} from '../apps/web/world-record'

const MINUTE = 60_000
const HOUR = 60 * MINUTE

const withStorage = () => {
  const storage = Effect.runSync(makeInMemoryStorage)
  return <A, E>(effect: Effect.Effect<A, E, StoragePort>): Promise<A> =>
    Effect.runPromise(Effect.provideService(effect, StoragePort, storage))
}

const metadata = { name: 'World', mode: 'survival', difficulty: 'normal' } as const

const session = (sessionId: string, ticks = 0): ListedSession => ({
  sessionId,
  metadata: { ...metadata, name: sessionId },
  state: { time: { ticks, dayLengthTicks: 24_000 } },
})

describe('world records', () => {
  it('marks a world as unfinished while it is open and finished after it closes', async () => {
    const run = withStorage()
    await run(openWorldRecord({ sessionId: 'a', metadata, now: 1_000 }))
    expect(Option.getOrThrow(await run(loadWorldIndexEntry(WorldId('a'))))).toMatchObject({
      createdAt: 1_000, lastPlayedAt: 1_000, playTimeMs: 0, teardownComplete: false,
    })
    await run(closeWorldRecord({ sessionId: 'a', openedAt: 1_000, now: 5_000 }))
    expect(Option.getOrThrow(await run(loadWorldIndexEntry(WorldId('a'))))).toMatchObject({
      createdAt: 1_000, lastPlayedAt: 5_000, playTimeMs: 4_000, teardownComplete: true,
    })
  })

  it('keeps the creation time and adds up the play time over two visits', async () => {
    const run = withStorage()
    await run(openWorldRecord({ sessionId: 'a', metadata, now: 1_000 }))
    await run(closeWorldRecord({ sessionId: 'a', openedAt: 1_000, now: 5_000 }))
    await run(openWorldRecord({ sessionId: 'a', metadata, now: 9_000 }))
    await run(closeWorldRecord({ sessionId: 'a', openedAt: 9_000, now: 10_000 }))
    expect(Option.getOrThrow(await run(loadWorldIndexEntry(WorldId('a'))))).toMatchObject({
      createdAt: 1_000, lastPlayedAt: 10_000, playTimeMs: 5_000, teardownComplete: true,
    })
  })

  it('never shortens the play time when the clock steps back', async () => {
    const run = withStorage()
    await run(openWorldRecord({ sessionId: 'a', metadata, now: 9_000 }))
    await run(closeWorldRecord({ sessionId: 'a', openedAt: 9_000, now: 1_000 }))
    expect(Option.getOrThrow(await run(loadWorldIndexEntry(WorldId('a')))).playTimeMs).toBe(0)
  })

  it('cuts a name longer than the index allows without splitting a character', async () => {
    const run = withStorage()
    await run(openWorldRecord({ sessionId: 'a', metadata: { ...metadata, name: `x${'𠮷'.repeat(40)}` }, now: 1 }))
    expect(Option.getOrThrow(await run(loadWorldIndexEntry(WorldId('a')))).name).toBe(`x${'𠮷'.repeat(31)}`)
  })

  it('lists and removes records by session id', async () => {
    const run = withStorage()
    await run(openWorldRecord({ sessionId: 'a', metadata, now: 1 }))
    await run(openWorldRecord({ sessionId: 'b', metadata, now: 2 }))
    expect([...(await run(listWorldRecords())).keys()].sort()).toEqual(['a', 'b'])
    await run(removeWorldRecord('a'))
    expect([...(await run(listWorldRecords())).keys()]).toEqual(['b'])
  })
})

describe('world list items', () => {
  const listAfter = async (openElsewhere: ReadonlySet<string> = new Set()) => {
    const run = withStorage()
    await run(openWorldRecord({ sessionId: 'closed', metadata, now: 0 }))
    await run(closeWorldRecord({ sessionId: 'closed', openedAt: 0, now: 65 * MINUTE }))
    await run(openWorldRecord({ sessionId: 'unfinished', metadata, now: 2 * HOUR }))
    return worldListItems({
      sessions: [session('unrecorded'), session('closed', 50_000), session('unfinished')],
      records: await run(listWorldRecords()),
      openElsewhere,
      now: 3 * HOUR + 5 * MINUTE,
      language: 'en',
    })
  }

  it('puts the most recently played world first and a world without a record last', async () => {
    expect((await listAfter()).map(({ sessionId, access }) => [sessionId, access])).toEqual([
      ['unfinished', 'needs-recovery'], ['closed', 'ready'], ['unrecorded', 'ready'],
    ])
  })

  it('reports a world held by another tab as locked before asking for recovery', async () => {
    expect((await listAfter(new Set(['unfinished'])))[0]).toMatchObject({ sessionId: 'unfinished', access: 'locked' })
  })

  it('describes the mode, difficulty, play time, last visit and day', async () => {
    const [, closed, unrecorded] = await listAfter()
    expect(closed?.description).toBe('Survival · Normal · Played 1 hour 5 minutes · Last played 2 hours ago · Day 3')
    expect(closed?.playTime).toBe('1 hour 5 minutes')
    expect(unrecorded?.description).toBe('Survival · Normal')
    expect(unrecorded).not.toHaveProperty('lastPlayed')
  })
})

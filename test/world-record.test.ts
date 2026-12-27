import { WorldId } from '@nerima-games/mc-kernel'
import { loadWorldIndexEntry, makeInMemoryStorage, StoragePort } from '@nerima-games/mc-save'
import { Effect, Option } from 'effect'
import { describe, expect, it } from 'vitest'

import {
  closeWorldRecord,
  extendWorldRecord,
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
    await run(openWorldRecord({ sessionId: 'a', metadata, savedBefore: false, now: 1_000 }))
    expect(Option.getOrThrow(await run(loadWorldIndexEntry(WorldId('a'))))).toMatchObject({
      createdAt: 1_000, lastPlayedAt: 1_000, playTimeMs: 0, teardownComplete: false,
    })
    await run(closeWorldRecord({ sessionId: 'a', since: 1_000, now: 5_000 }))
    expect(Option.getOrThrow(await run(loadWorldIndexEntry(WorldId('a'))))).toMatchObject({
      createdAt: 1_000, lastPlayedAt: 5_000, playTimeMs: 4_000, teardownComplete: true,
    })
  })

  it('keeps the creation time and adds up the play time over two visits', async () => {
    const run = withStorage()
    await run(openWorldRecord({ sessionId: 'a', metadata, savedBefore: false, now: 1_000 }))
    await run(closeWorldRecord({ sessionId: 'a', since: 1_000, now: 5_000 }))
    await run(openWorldRecord({ sessionId: 'a', metadata, savedBefore: false, now: 9_000 }))
    await run(closeWorldRecord({ sessionId: 'a', since: 9_000, now: 10_000 }))
    expect(Option.getOrThrow(await run(loadWorldIndexEntry(WorldId('a'))))).toMatchObject({
      createdAt: 1_000, lastPlayedAt: 10_000, playTimeMs: 5_000, teardownComplete: true,
    })
  })

  it('never shortens the play time when the clock steps back', async () => {
    const run = withStorage()
    await run(openWorldRecord({ sessionId: 'a', metadata, savedBefore: false, now: 9_000 }))
    await run(closeWorldRecord({ sessionId: 'a', since: 9_000, now: 1_000 }))
    expect(Option.getOrThrow(await run(loadWorldIndexEntry(WorldId('a')))).playTimeMs).toBe(0)
  })

  it('adds play time without marking the world as finished', async () => {
    const run = withStorage()
    await run(openWorldRecord({ sessionId: 'a', metadata, savedBefore: false, now: 1_000 }))
    await run(extendWorldRecord({ sessionId: 'a', since: 1_000, now: 5_000 }))
    expect(Option.getOrThrow(await run(loadWorldIndexEntry(WorldId('a'))))).toMatchObject({
      createdAt: 1_000, lastPlayedAt: 5_000, playTimeMs: 4_000, teardownComplete: false,
    })
  })

  it('cuts a name longer than the index allows without splitting a character', async () => {
    const run = withStorage()
    await run(openWorldRecord({ sessionId: 'a', metadata: { ...metadata, name: `x${'𠮷'.repeat(40)}` }, savedBefore: false, now: 1 }))
    expect(Option.getOrThrow(await run(loadWorldIndexEntry(WorldId('a')))).name).toBe(`x${'𠮷'.repeat(31)}`)
  })

  it('lists and removes records by session id', async () => {
    const run = withStorage()
    await run(openWorldRecord({ sessionId: 'a', metadata, savedBefore: false, now: 1 }))
    await run(openWorldRecord({ sessionId: 'b', metadata, savedBefore: false, now: 2 }))
    expect([...(await run(listWorldRecords())).keys()].sort()).toEqual(['a', 'b'])
    await run(removeWorldRecord('a'))
    expect([...(await run(listWorldRecords())).keys()]).toEqual(['b'])
  })
})

describe('world list items', () => {
  const listAfter = async (openElsewhere: ReadonlySet<string> = new Set()) => {
    const run = withStorage()
    await run(openWorldRecord({ sessionId: 'closed', metadata, savedBefore: false, now: 1 }))
    await run(closeWorldRecord({ sessionId: 'closed', since: 1, now: 65 * MINUTE + 1 }))
    await run(openWorldRecord({ sessionId: 'unfinished', metadata, savedBefore: false, now: 2 * HOUR }))
    return worldListItems({
      sessions: [session('unrecorded'), session('closed', 50_000), session('unfinished')],
      records: await run(listWorldRecords()),
      openElsewhere,
      now: 3 * HOUR + 5 * MINUTE + 1,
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

  it('names the world the title continues, its mode and its last visit', async () => {
    const [, closed, unrecorded] = await listAfter()
    expect(closed?.continueText).toBe('closed · Survival · Played 2 hours ago')
    expect(unrecorded).not.toHaveProperty('continueText')
  })

  it('gives no play time for a world saved before it was first recorded', async () => {
    const run = withStorage()
    await run(openWorldRecord({ sessionId: 'older', metadata, savedBefore: true, now: HOUR }))
    await run(closeWorldRecord({ sessionId: 'older', since: HOUR, now: 2 * HOUR }))
    await run(openWorldRecord({ sessionId: 'older', metadata, savedBefore: true, now: 3 * HOUR }))
    const list = async (language: 'en' | 'ja') => worldListItems({
      sessions: [session('older')], records: await run(listWorldRecords()), openElsewhere: new Set(), now: 5 * HOUR, language,
    })
    const [en] = await list('en')
    expect(en).not.toHaveProperty('playTime')
    expect(en).toMatchObject({ lastPlayed: 3 * HOUR, description: 'Survival · Normal · Last played 2 hours ago · Day 1' })
    const twoHoursAgo = new Intl.RelativeTimeFormat('ja', { numeric: 'auto' }).format(-2, 'hour')
    expect((await list('ja'))[0]?.description).toBe(`サバイバル · ノーマル · 最終プレイ ${twoHoursAgo} · 1日目`)
  })
})

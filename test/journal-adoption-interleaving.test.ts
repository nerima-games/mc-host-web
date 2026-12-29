import { describe, expect, it } from 'vitest'
import { Effect, Option } from 'effect'
import { makeInMemoryStorage, StoragePort } from '@nerima-games/mc-save'

import { adoptSessionChanges, loadSessionChunks, openSession, saveSession } from '../apps/web/session-persistence'
import { dimensionChunk, sessionState } from './fixtures/session-state'

const metadata = { name: 'World', mode: 'survival', difficulty: 'normal' } as const
const snapshot = (revision: string, marker: number) => ({
  sessionId: 'world', revision, metadata, state: sessionState(marker),
  chunks: [dimensionChunk('overworld', 0, 0, marker)],
})

describe('journal adoption interleavings', () => {
  it('retries when the live revision changes between validation and extension', async () => {
    const storage = await Effect.runPromise(makeInMemoryStorage)
    await Effect.runPromise(saveSession(snapshot('base', 1)).pipe(Effect.provideService(StoragePort, storage)))
    let reads = 0
    const concurrent = {
      ...storage,
      readBatch: (keys: Parameters<typeof storage.readBatch>[0]) => storage.readBatch(keys).pipe(
        Effect.tap(() => ++reads === 1
          ? saveSession(snapshot('inflight', 2)).pipe(Effect.provideService(StoragePort, storage))
          : Effect.void),
      ),
    }
    const outcome = await Effect.runPromise(adoptSessionChanges(snapshot('journal', 3), ['base', 'inflight'])
      .pipe(Effect.provideService(StoragePort, concurrent)))
    expect(outcome).toBe('adopted')
    const opened = Option.getOrThrow(await Effect.runPromise(openSession('world').pipe(Effect.provideService(StoragePort, storage))))
    const chunks = await Effect.runPromise(loadSessionChunks(opened.head).pipe(Effect.provideService(StoragePort, storage)))
    expect(opened.head.revision).toBe('journal')
    expect(opened.head.state.seed).toBe(3)
    expect(chunks[0]?.chunk.blocks[0]).toBe(3)
  })

  it('reports damage when extension loses a chunk but the live revision did not change', async () => {
    const storage = await Effect.runPromise(makeInMemoryStorage)
    await Effect.runPromise(saveSession(snapshot('base', 1)).pipe(Effect.provideService(StoragePort, storage)))
    let reads = 0
    const missing = {
      ...storage,
      readBatch: (keys: Parameters<typeof storage.readBatch>[0]) => ++reads === 2
        ? Effect.succeed(keys.map(() => Option.none()))
        : storage.readBatch(keys),
    }
    const outcome = await Effect.runPromise(adoptSessionChanges(snapshot('journal', 3), ['base'])
      .pipe(Effect.provideService(StoragePort, missing)))
    expect(outcome).toBe('damaged')
    expect(reads).toBe(2)
    const opened = Option.getOrThrow(await Effect.runPromise(openSession('world').pipe(Effect.provideService(StoragePort, storage))))
    expect(opened.head.revision).toBe('base')
  })
})

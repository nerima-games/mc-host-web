import { makeInMemoryStorage, StoragePort } from '@nerima-games/mc-save'
import { ChunkCapacity, generatedChunkSource, makeChunkStore, NoiseSeed, type ChunkSource } from '@nerima-games/mc-worldgen'
import { Effect, Option } from 'effect'
import { describe, expect, it } from 'vitest'

import { createChunkArchive } from '../apps/web/chunk-archive'
import { makeSessionChunkSource, openSession, saveSession } from '../apps/web/session-persistence'
import { createSessionSaveCoordinator } from '../apps/web/session-save-coordinator'
import { coordOf, sessionState } from './fixtures/session-state'

const SEED = 20260728
const STRONGHOLD_ID = 'stronghold:20260728:0:0'
const STRONGHOLD_CHUNK = coordOf(8, 12)

const streamedChunk = (source: ChunkSource) => Effect.gen(function* () {
  const store = yield* makeChunkStore(source, ChunkCapacity(1))
  yield* store.load(STRONGHOLD_CHUNK)
  const chunk = yield* store.snapshot(STRONGHOLD_CHUNK)
  if (chunk === undefined) throw new Error('the stronghold chunk is not resident')
  return chunk
})

describe('structure markers', () => {
  it('survive unloading, saving and reopening a chunk', async () => {
    const storage = await Effect.runPromise(makeInMemoryStorage)
    const generated = await Effect.runPromise(streamedChunk(generatedChunkSource(NoiseSeed(SEED))))
    expect(generated).toMatchObject({
      naturalStructureIds: expect.arrayContaining([STRONGHOLD_ID]),
      naturalStructureMarkers: expect.arrayContaining([{
        kind: 'loot-chest', lootTable: 'stronghold', structureId: STRONGHOLD_ID, structureKind: 'stronghold', x: 135, y: 6, z: 200,
      }]),
    })

    const coordinator = createSessionSaveCoordinator({
      archive: createChunkArchive(),
      snapshotResidents: async () => [],
      currentGeneration: () => 0,
      snapshotState: async () => sessionState(SEED),
      publish: async ({ state, chunks }) => {
        await Effect.runPromise(saveSession({
          sessionId: 'markers', revision: 'r1', metadata: { name: 'Markers', mode: 'survival', difficulty: 'normal' }, state, chunks,
        }).pipe(Effect.provideService(StoragePort, storage)))
      },
    })
    coordinator.retainChunk({ dimension: 'overworld', chunk: generated })
    await coordinator.requestSave()

    const reopened = await Effect.runPromise(Effect.gen(function* () {
      const { head } = Option.getOrThrow(yield* openSession('markers'))
      const { source } = yield* makeSessionChunkSource(head, 'overworld', () => Effect.die('the saved chunk was not used'))
      return yield* streamedChunk(source)
    }).pipe(Effect.provideService(StoragePort, storage)))

    // The chunk format fills in the End feature fields an overworld chunk is generated without.
    expect(reopened).toEqual({ ...generated, endFeatureIds: [], endFeatureMarkers: [] })
  })
})

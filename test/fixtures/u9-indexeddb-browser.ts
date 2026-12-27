import { Effect, Option, Result, Schema } from 'effect'
import { indexedDbStorageLayer, makeIdbDatabaseName, StoragePort } from '@nerima-games/mc-save'
import { MapId, PositionAxis, position } from '@nerima-games/mc-kernel'
import { CropSnapshotSchema, MapSnapshotSchema, emptyBrewingState, itemStack } from '@nerima-games/mc-sim'
import { emptyStatusEffectState, makeGeneratedWorld } from '@nerima-games/mx-gameplay'
import { EMPTY_END_STATE, EMPTY_ENTITY_ROSTERS, EMPTY_VILLAGER_STATE, loadSession, saveSession, type SessionState } from '../../apps/web/session-persistence'

export const exerciseIndexedDb = async (): Promise<{ mapId: number | undefined; pixelsMatch: boolean; otherMaps: number; unchanged: boolean; failed: boolean }> => {
  const layer = indexedDbStorageLayer({ factory: indexedDB, databaseName: makeIdbDatabaseName(`u9-${crypto.randomUUID()}`) })
  return Effect.runPromise(Effect.gen(function* () {
    const world = yield* makeGeneratedWorld({ dimension: 'overworld', spawnX: 0.5, spawnZ: 0.5 })
    const inventory = yield* world.inventory.storageSnapshot
    const slots = [...inventory.inventory.slots]
    const item = Result.getOrThrow(itemStack('filled_map', 1))
    slots[27] = { ...item, components: { ...item.components, mapId: MapId(1) } }
    const maps = Schema.decodeUnknownSync(MapSnapshotSchema)({ version: 1, nextId: 2, maps: [{
      id: 1, dimension: 'overworld', center: { x: 0, z: 0 }, scale: 0, pixels: btoa(String.fromCharCode(...new Uint8Array(16_384).fill(7))),
    }] })
    const state: SessionState = {
      seed: 1, dimension: 'overworld', player: yield* world.player.pose,
      storage: { ...inventory, inventory: { slots } }, containerStorage: yield* world.inventory.containerStorageSnapshot,
      vitals: yield* world.vitals.snapshot, time: { ticks: 42, dayLengthTicks: 24_000 }, weather: { weather: 'clear', remainingSecs: 120 },
      redstone: { levers: [], outputs: [] }, furnaces: [], portals: [], crops: yield* Schema.decodeUnknownEffect(CropSnapshotSchema)({ crops: [] }),
      entities: EMPTY_ENTITY_ROSTERS, villagers: EMPTY_VILLAGER_STATE, brewing: Result.getOrThrow(emptyBrewingState()),
      statusEffects: emptyStatusEffectState(), end: EMPTY_END_STATE, maps,
      worldSpawn: { version: 1, kind: 'known', dimension: 'overworld', position: position(PositionAxis(2), PositionAxis(70), PositionAxis(3)) },
    }
    const metadata = { name: 'IndexedDB map', mode: 'survival' as const, difficulty: 'normal' as const }
    yield* saveSession({ sessionId: 'world-a', revision: 'r1', metadata, state, chunks: [] })
    yield* saveSession({ sessionId: 'world-b', revision: 'r1', metadata,
      state: { ...state, maps: Schema.decodeUnknownSync(MapSnapshotSchema)({ version: 1, nextId: 1, maps: [] }) }, chunks: [] })
    const adapter = yield* StoragePort
    const failure = yield* Effect.result(saveSession({ sessionId: 'world-a', revision: 'r2', metadata, state, chunks: [] }).pipe(
      Effect.provideService(StoragePort, { ...adapter,
        // The stored head exists, so IndexedDB itself has to roll back what precedes it in the batch.
        commitBatch: (mutations) => adapter.commitBatch(mutations.map((mutation) =>
          mutation.key === 'mc-compose/session/world-a/head' ? { ...mutation, expected: Option.none() } : mutation)),
      }),
    ))
    const a = Option.getOrThrow(yield* loadSession('world-a'))
    const b = Option.getOrThrow(yield* loadSession('world-b'))
    return { mapId: a.state.storage.inventory.slots[27]?.components.mapId, pixelsMatch: a.state.maps.maps[0]?.pixels === maps.maps[0]?.pixels,
      otherMaps: b.state.maps.maps.length, unchanged: a.revision === 'r1' && a.state.time.ticks === 42,
      failed: Result.isFailure(failure) }
  }).pipe(Effect.provide(layer)))
}

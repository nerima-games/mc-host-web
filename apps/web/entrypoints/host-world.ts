import { makeOwnerBackedHost, type OwnerBackedInventory, type OwnerBackedOwnerIds } from '../owner-backed-services'
import { BlockAxis, blockPosition, PositionAxis, WorldIdSchema, position as worldPosition, type WorldWriteBatch } from '@nerima-games/mc-kernel'
import { Cause, Effect, Exit, Result, Schema, type Brand } from 'effect'
import type { DimensionChunkContext } from '../chunk-streaming'
import type { PlayerUiRuntimeContext } from '../player-ui-runtime'
import type { BedRespawnLocation } from '../sleep-runtime'
import { makeSessionChunkSource, type SessionState } from '../session-persistence'
import { GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID, GAMEPLAY_VITALS_OWNER_ID, gameplayOwnerRegistrations, makeGeneratedWorld, restoreStatusEffects, type GameplayFrameState, type GeneratedWorld, type MobBehaviour } from '@nerima-games/mx-gameplay'
import { makeTimeService, makeWeatherService } from '@nerima-games/mc-sim'
import { gameplayOwnerInitialState, restoreInitialWorld, restoreLoadedSessionServices } from '../session-restoration'
import type { GameplayCommitServices } from '../host-modules'
import type { ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { initializeSessionWorld } from '../session-world'
import type { PlatformAdapters } from '../platform-adapters'
import { makeHostWorldWrite } from '../world-write-port'

type HostWorld = GeneratedWorld<MobBehaviour>
type HostWorldInitialization = Parameters<typeof initializeSessionWorld<HostWorld>>[0]

export const initializeHostWorld = async (
  context: Omit<HostWorldInitialization, 'loadSavedChunks' | 'makeWorld' | 'restoreEntities' | 'snapshotEntities'> &
    Pick<PlatformAdapters, 'runStorage' | 'storageContext'>,
  failBoot: (reason: string, detail?: unknown) => void,
): Promise<Result.Result.Success<Awaited<ReturnType<typeof initializeSessionWorld<HostWorld>>>> | undefined> => {
  const result = await initializeSessionWorld<HostWorld>({
    ...context,
    loadSavedChunks: (session, dimension, fallback) => context.runStorage(
      Effect.provide(makeSessionChunkSource(session, dimension, fallback), context.storageContext),
    ),
    makeWorld: ({ seed, chunkSource, dimension }) => Effect.runPromise(
      makeGeneratedWorld<MobBehaviour>({ seed, chunkSource, dimension }),
    ),
    restoreEntities: (targetWorld, roster) => Effect.runSync(
      targetWorld.entities.restore(roster as Parameters<typeof targetWorld.entities.restore>[0]),
    ),
    snapshotEntities: (targetWorld) => Effect.runSync(targetWorld.entities.snapshot),
  })
  if (Result.isFailure(result)) {
    failBoot('saved entity rosters could not be merged', result.failure)
    return undefined
  }
  return result.success
}

export const initializeHostOwners = async (context: {
  readonly generatedWorld: HostWorld
  readonly loadedSessionState: SessionState | undefined
  readonly initialEntities: Result.Result.Success<Awaited<ReturnType<typeof initializeSessionWorld<HostWorld>>>>['entities']
  readonly sessionId: string
  readonly getChunkStore: ChunkStoreRegistryApi['forDimension']
  readonly failBoot: (reason: string, detail?: unknown) => void
}): Promise<{
  readonly initialSpawnPose: Effect.Success<HostWorld['player']['pose']>
  readonly initialSpawnDimension: Effect.Success<HostWorld['player']['dimension']>
  readonly time: Effect.Success<ReturnType<typeof makeTimeService>>
  readonly weather: Effect.Success<ReturnType<typeof makeWeatherService>>
  readonly hostChunkStores: ChunkStoreRegistryApi
  readonly hostWorldWrite: Effect.Success<ReturnType<typeof makeHostWorldWrite>>
  readonly ownerIds: OwnerBackedOwnerIds
  readonly ownerBacked: Effect.Success<ReturnType<typeof makeOwnerBackedHost>>
  readonly world: Pick<HostWorld, 'chunkStore' | 'worldgenChunkStore'> & Effect.Success<ReturnType<typeof makeOwnerBackedHost>>['views']
} | undefined> => {
  const { generatedWorld, loadedSessionState, failBoot } = context
  const initialSpawnPose = await Effect.runPromise(generatedWorld.player.pose)
  const initialSpawnDimension = await Effect.runPromise(generatedWorld.player.dimension)
  const time = await Effect.runPromise(makeTimeService())
  const weather = await Effect.runPromise(makeWeatherService())
  const ownerInitialState = gameplayOwnerInitialState(loadedSessionState, {
    pose: initialSpawnPose,
    dimension: initialSpawnDimension,
    storage: await Effect.runPromise(generatedWorld.inventory.storageSnapshot),
    vitals: await Effect.runPromise(generatedWorld.vitals.snapshot),
  }, context.initialEntities)
  if (Result.isFailure(ownerInitialState)) {
    failBoot('saved player pose decoding failed', ownerInitialState.failure)
    return undefined
  }
  const owners = gameplayOwnerRegistrations(ownerInitialState.success)
  if (Result.isFailure(owners)) {
    failBoot('gameplay owner registration failed', owners.failure)
    return undefined
  }
  // This registry is called only after the dimension resolver exists.
  const hostChunkStores: ChunkStoreRegistryApi = { forDimension: (dimension) => context.getChunkStore(dimension) }
  const result = await Effect.runPromiseExit(Effect.flatMap(
    Schema.decodeEffect(WorldIdSchema)(context.sessionId),
    (worldId) => makeHostWorldWrite({ world: worldId, owners: owners.success, chunkStores: hostChunkStores }),
  ))
  if (Exit.isFailure(result)) {
    failBoot('world commit coordinator creation failed', Cause.squash(result.cause))
    return undefined
  }
  const hostWorldWrite = result.value
  const ownerIds: OwnerBackedOwnerIds = {
    player: GAMEPLAY_PLAYER_OWNER_ID,
    playerStorage: GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
    vitals: GAMEPLAY_VITALS_OWNER_ID,
    entities: GAMEPLAY_ENTITIES_OWNER_ID,
  }
  const ownerBacked = await Effect.runPromise(makeOwnerBackedHost({
    coordinator: hostWorldWrite.coordinator, world: generatedWorld, ownerIds,
  }))
  const world = {
    chunkStore: generatedWorld.chunkStore,
    worldgenChunkStore: generatedWorld.worldgenChunkStore,
    ...ownerBacked.views,
  }
  return { initialSpawnPose, initialSpawnDimension, time, weather, hostChunkStores, hostWorldWrite, ownerIds, ownerBacked, world }
}

export const restoreHostInitialWorld = async (
  state: SessionState | undefined,
  isCreativeMode: boolean,
  inventory: OwnerBackedInventory,
): Promise<void> => restoreInitialWorld(state, isCreativeMode, {
  restoreContainerStorage: (saved) => Effect.runPromise(inventory.restoreContainerStorage(saved.containerStorage)),
  addCreativeStartingItems: () => addHostCreativeStartingItems(inventory),
})

export const restoreHostWorldServices = async (context: {
  readonly state: SessionState | undefined
  readonly time: Effect.Success<ReturnType<typeof makeTimeService>>
  readonly weather: Effect.Success<ReturnType<typeof makeWeatherService>>
  readonly gameplayState: GameplayFrameState
  readonly gameplayCommit: GameplayCommitServices
}): Promise<void> => restoreLoadedSessionServices(context.state, {
  restoreTime: (state) => Effect.runPromise(context.time.restore(state.time)),
  restoreWeather: (state) => Effect.runPromise(context.weather.restore(state.weather)),
  restoreStatusEffects: (state) => Effect.runPromise(
    restoreStatusEffects(context.gameplayState, state.statusEffects, context.gameplayCommit),
  ),
  restoreEnderDragon: (state) => Effect.runPromise(context.gameplayState.enderDragonEncounter.restore(state.end.dragon)),
})

export const createHostBlockWriter = (
  hostWorldWrite: Effect.Success<ReturnType<typeof makeHostWorldWrite>>,
  dimensionIds: Record<SessionState['dimension'], WorldWriteBatch['dimension']>,
): PlayerUiRuntimeContext['writeBlocks'] => {
  // The one host write path into the world: each call is one port batch, and
  // both revisions are read right before applyBatch. Callers submit unique
  // positions (the port rejects duplicates as WorldWriteInvalidBatch). A
  // WorldWriteConflict is returned, not retried: a retry would read the new
  // revisions and overwrite the write that caused the conflict.
  return (dimension, edits) =>
    Effect.gen(function* () {
      const { coordinator, port } = hostWorldWrite
      yield* port.applyBatch({
        world: coordinator.worldId,
        expectedWorldRevision: yield* coordinator.revision,
        dimension: dimensionIds[dimension],
        expectedDimensionRevision: yield* coordinator.dimensionRevision(dimension),
        edits,
      })
    })
}

export const restoreHostRespawnLocation = (
  restoredRespawn: NonNullable<SessionState['workstations']>['respawn'] | undefined,
): Result.Result<BedRespawnLocation | null, Brand.BrandError> => {
  // The session stores plain coordinates; a respawn point needs finite
  // position axes and an integral bed cell, and a failed check fails the boot.
  return restoredRespawn == null
    ? Result.succeed(null)
    : Result.gen(function* () {
        const position = worldPosition(
          yield* PositionAxis.result(restoredRespawn.position.x),
          yield* PositionAxis.result(restoredRespawn.position.y),
          yield* PositionAxis.result(restoredRespawn.position.z),
        )
        const bedPosition = blockPosition(
          yield* BlockAxis.result(Math.floor(position.x)),
          yield* BlockAxis.result(Math.floor(position.y) - 1),
          yield* BlockAxis.result(Math.floor(position.z)),
        )
        return { dimension: 'overworld', position, bedPosition }
      })
}

// Gameplay stages keep one stable service reference while every operation is
// dispatched to the currently active dimension's backing store.
export const createActiveChunkStore = <T extends DimensionChunkContext['chunkStore']>(
  initial: T,
  getCurrent: () => DimensionChunkContext,
): T => new Proxy(initial, {
  get: (_target, property) => Reflect.get(getCurrent().chunkStore, property),
})

export const addHostCreativeStartingItems = async (inventory: Pick<OwnerBackedInventory, 'add'>): Promise<void> => {
  await Effect.runPromise(inventory.add('redstone_dust', 16))
  await Effect.runPromise(inventory.add('lever', 4))
  await Effect.runPromise(inventory.add('redstone_lamp', 8))
  await Effect.runPromise(inventory.add('piston', 4))
}

export const readHostBlockAt = (
  store: DimensionChunkContext['chunkStore'],
  position: Parameters<PlayerUiRuntimeContext['readBlockAt']>[0],
): ReturnType<PlayerUiRuntimeContext['readBlockAt']> => Effect.map(store.getBlock(position), (reading) =>
  reading._tag === 'Block'
    ? { _tag: 'Block', block: reading.block }
    : { _tag: 'Unavailable' })

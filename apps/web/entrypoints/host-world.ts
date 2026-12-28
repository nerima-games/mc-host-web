import type { HostBootFailure } from './host-boot'
import { MAX_STREAM_CHUNK_CAPACITY } from '../chunk-capacity'
import { destroyedEndCrystalIds, placeEndCrystals } from '../end-crystals'
import { makeOwnerBackedHost, type OwnerBackedInventory, type OwnerBackedOwnerIds } from '../owner-backed-services'
import { AngleRadians, BlockAxis, PositionAxis, WorldIdSchema, position, type RecipeTable, type WorldWriteBatch } from '@nerima-games/mc-kernel'
import { Cause, Effect, Exit, Option, Ref, Result, Schema } from 'effect'
import type { PlayerUiRuntimeContext } from '../player-ui-runtime'
import { forEachSessionChunk, type SessionState } from '../session-persistence'
import { EYE_LEVEL_OFFSET, GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID, GAMEPLAY_VITALS_OWNER_ID, gameplayOwnerRegistrations, makeGeneratedWorld, restoreStatusEffects, type GameplayFrameState, type GeneratedWorld, type MobBehaviour } from '@nerima-games/mx-gameplay'
import { ACHIEVEMENT_OWNER_REGISTRATION, makeTimeService, makeWeatherService, makeWorldSpawnService } from '@nerima-games/mc-sim'
import { gameplayOwnerInitialState, restoreInitialWorld, restoreLoadedSessionServices } from '../session-restoration'
import type { GameplayCommitServices } from '../host-modules'
import type { ChunkStoreRegistryApi } from '@nerima-games/mc-worldgen'
import { initializeSessionWorld } from '../session-world'
import type { PlatformAdapters } from '../platform-adapters'
import { makeHostWorldWrite, makeWorldWritePortFromCoordinator } from '../world-write-port'
import { wrapContainerBreakCommit } from '../container-break-commit'

type HostWorld = GeneratedWorld<MobBehaviour>
type HostWorldInitialization = Parameters<typeof initializeSessionWorld<HostWorld>>[0]

export const locateNewWorldSpawn: HostWorldInitialization['locateNewWorldSpawn'] = ({ seed, chunkSource }) =>
  Effect.runPromise(Effect.gen(function* () {
    const world = yield* makeGeneratedWorld<MobBehaviour>({ seed, chunkSource, dimension: 'overworld' })
    const { feetPosition } = yield* world.player.pose
    return { x: BlockAxis(Math.floor(feetPosition.x)), z: BlockAxis(Math.floor(feetPosition.z)) }
  }))

export const initializeHostWorld = async (
  context: Omit<HostWorldInitialization, 'loadSavedChunks' | 'locateNewWorldSpawn' | 'makeWorld' | 'restoreEntities' | 'snapshotEntities'> &
    Pick<PlatformAdapters, 'runStorage' | 'storageContext'> & { readonly recipeTable: RecipeTable },
  failBoot: HostBootFailure,
): Promise<(Result.Result.Success<Awaited<ReturnType<typeof initializeSessionWorld<HostWorld>>>> & { readonly loadedSessionState: SessionState | undefined }) | undefined> => {
  const result = await initializeSessionWorld<HostWorld>({
    ...context,
    locateNewWorldSpawn,
    loadSavedChunks: (session, accept) => context.runStorage(
      Effect.provide(forEachSessionChunk(session, accept), context.storageContext),
    ),
    makeWorld: ({ seed, chunkSource, dimension }) => Effect.runPromise(
      // Saved worlds that recorded no spawn point were created at the origin column, so a loaded session keeps it.
      // A server places its players on the origin column. Without coordinates mx-gameplay searches for dry land.
      makeGeneratedWorld<MobBehaviour>({ seed, chunkSource, dimension, chunkCapacity: MAX_STREAM_CHUNK_CAPACITY, recipeTable: context.recipeTable, ...(Option.isSome(context.loadedSession) || context.serverSeed !== undefined ? { spawnX: 0.5, spawnZ: 0.5 } : {}) }),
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
  return { ...result.success, loadedSessionState: Option.isSome(context.loadedSession) ? context.loadedSession.value.state : undefined }
}

export const selectInitialSpawnPose = (generated: Effect.Success<HostWorld['player']['pose']>, perfDebug: boolean, loaded: boolean): Effect.Success<HostWorld['player']['pose']> =>
  perfDebug && !loaded
    ? { feetPosition: position(PositionAxis(8), PositionAxis(48 - EYE_LEVEL_OFFSET), PositionAxis(32)), yawRadians: AngleRadians(0), pitchRadians: AngleRadians(-0.16) }
    : generated

export const initializeHostOwners = async (context: {
  readonly generatedWorld: HostWorld
  readonly perfDebug: boolean
  readonly loadedSessionState: SessionState | undefined
  readonly serverSeed?: number | undefined
  readonly isMultiplayer: boolean
  readonly initialEntities: Result.Result.Success<Awaited<ReturnType<typeof initializeSessionWorld<HostWorld>>>>['entities']
  readonly sessionId: string
  readonly getChunkStore: ChunkStoreRegistryApi['forDimension']
  readonly failBoot: HostBootFailure
  readonly containerBreak: Omit<Parameters<typeof wrapContainerBreakCommit>[1], 'inventory'>
}): Promise<{
  readonly initialSpawnPose: Effect.Success<HostWorld['player']['pose']>
  readonly initialSpawnDimension: Effect.Success<HostWorld['player']['dimension']>
  readonly time: Effect.Success<ReturnType<typeof makeTimeService>>
  readonly worldSpawn: Effect.Success<ReturnType<typeof makeWorldSpawnService>>
  readonly getCompassSpawn: Effect.Success<ReturnType<typeof makeWorldSpawnService>>['getWorldSpawn']
  readonly weather: Effect.Success<ReturnType<typeof makeWeatherService>>
  readonly hostChunkStores: ChunkStoreRegistryApi
  readonly hostWorldWrite: Effect.Success<ReturnType<typeof makeHostWorldWrite>>
  readonly ownerIds: OwnerBackedOwnerIds
  readonly ownerBacked: Effect.Success<ReturnType<typeof makeOwnerBackedHost>>
  readonly world: Pick<HostWorld, 'chunkStore' | 'worldgenChunkStore'> & Effect.Success<ReturnType<typeof makeOwnerBackedHost>>['views']
} | undefined> => {
  const { generatedWorld, loadedSessionState, failBoot } = context
  const generatedSpawnPose = await Effect.runPromise(generatedWorld.player.pose)
  const selectedSpawnPose = selectInitialSpawnPose(generatedSpawnPose, context.perfDebug, loadedSessionState !== undefined)
  const savedSpawn = context.serverSeed === undefined ? loadedSessionState?.worldSpawn : undefined
  const initialSpawnPose = savedSpawn?.kind === 'known' ? { ...selectedSpawnPose, feetPosition: savedSpawn.position } : selectedSpawnPose
  const initialSpawnDimension = 'overworld'
  const time = await Effect.runPromise(makeTimeService())
  const worldSpawn = await Effect.runPromise(makeWorldSpawnService())
  if (loadedSessionState === undefined) {
    await Effect.runPromise(worldSpawn.recordGeneratedSpawn({ dimension: initialSpawnDimension, position: initialSpawnPose.feetPosition }))
  } else {
    await Effect.runPromise(worldSpawn.restore(loadedSessionState.worldSpawn))
  }
  // A server session still saves the world it loaded, spawn included, but the server places players at its own start.
  const compassSpawn = context.serverSeed === undefined ? worldSpawn : await Effect.runPromise(Effect.tap(
    makeWorldSpawnService(),
    (service) => service.recordGeneratedSpawn({ dimension: initialSpawnDimension, position: initialSpawnPose.feetPosition }),
  ))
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
    (worldId) => makeHostWorldWrite({
      world: worldId, owners: [...owners.success, ACHIEVEMENT_OWNER_REGISTRATION], chunkStores: hostChunkStores,
    }),
  ))
  if (Exit.isFailure(result)) {
    failBoot('world commit coordinator creation failed', Cause.squash(result.cause))
    return undefined
  }
  const coordinator = !context.isMultiplayer
    ? wrapContainerBreakCommit(result.value.coordinator, { ...context.containerBreak, inventory: generatedWorld.inventory })
    : result.value.coordinator
  const hostWorldWrite = { coordinator, port: makeWorldWritePortFromCoordinator(coordinator) }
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
  return { initialSpawnPose, initialSpawnDimension, time, worldSpawn, getCompassSpawn: compassSpawn.getWorldSpawn, weather, hostChunkStores, hostWorldWrite, ownerIds, ownerBacked, world }
}

export const restoreHostInitialWorld = async (
  state: SessionState | undefined,
  isCreativeMode: boolean,
  inventory: OwnerBackedInventory,
): Promise<void> => restoreInitialWorld(state, isCreativeMode, {
  restoreContainerStorage: (saved) => Effect.runPromise(inventory.restoreContainerStorage(saved.containerStorage)),
  addCreativeStartingItems: () => addHostCreativeStartingItems(inventory),
})

export const restoreHostPassiveSpawn = (
  state: Pick<GameplayFrameState, 'passiveInitialSpawnPending'>,
  hasLoadedSession: boolean,
): Effect.Effect<void> => hasLoadedSession ? Ref.set(state.passiveInitialSpawnPending, false) : Effect.void

export const restoreHostWorldServices = async (context: {
  readonly state: SessionState | undefined
  readonly time: Effect.Success<ReturnType<typeof makeTimeService>>
  readonly weather: Effect.Success<ReturnType<typeof makeWeatherService>>
  readonly gameplayState: GameplayFrameState
  readonly gameplayCommit: GameplayCommitServices
}): Promise<void> => {
  await Effect.runPromise(restoreHostPassiveSpawn(context.gameplayState, context.state !== undefined))
  await restoreLoadedSessionServices(context.state, {
    restoreTime: (state) => Effect.runPromise(context.time.restore(state.time)),
    restoreWeather: (state) => Effect.runPromise(context.weather.restore(state.weather)),
    restoreStatusEffects: (state) => Effect.runPromise(
      restoreStatusEffects(context.gameplayState, state.statusEffects, context.gameplayCommit),
    ),
    restoreEnderDragon: (state) => Effect.runPromise(context.gameplayState.enderDragonEncounter.restore(state.end.dragon)),
  })
}

/** The multiplayer protocol carries no crystals, so a server session places none and keeps the saved list. */
export const restoreHostEndCrystals = (
  context: {
    readonly state: SessionState | undefined
    readonly seed: number
    readonly isMultiplayer: boolean
    readonly gameplayState: Pick<GameplayFrameState, 'enderDragonEncounter'>
    readonly coordinator: Parameters<typeof destroyedEndCrystalIds>[0]
  },
  failBoot: HostBootFailure,
): { readonly destroyedIds: () => ReadonlyArray<string> } | undefined => {
  const saved = context.state?.end.destroyedCrystals ?? []
  if (context.isMultiplayer) return { destroyedIds: () => saved }
  const placed = Effect.runSync(placeEndCrystals(context.gameplayState.enderDragonEncounter, context.seed, saved))
  if (placed._tag === 'Rejected') {
    failBoot('End crystals could not be placed', placed.reason)
    return undefined
  }
  return { destroyedIds: () => Effect.runSync(destroyedEndCrystalIds(context.coordinator)) }
}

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

export const addHostCreativeStartingItems = async (inventory: Pick<OwnerBackedInventory, 'add'>): Promise<void> => {
  await Effect.runPromise(inventory.add('redstone_dust', 16))
  await Effect.runPromise(inventory.add('lever', 4))
  await Effect.runPromise(inventory.add('redstone_lamp', 8))
  await Effect.runPromise(inventory.add('piston', 4))
}


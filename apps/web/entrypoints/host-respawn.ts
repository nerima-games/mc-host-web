import { BlockAxis, blockPosition, chunkCoordOfBlock, PositionAxis, position as worldPosition, blockTypeOfId, type BlockRegistryResolutionFailure, type ChunkCoord, type Position } from '@nerima-games/mc-kernel'
import { makeVehicleService, OccupantId, type Vehicle } from '@nerima-games/mc-sim'
import { chunkKeyOf } from '@nerima-games/mc-render'
import { CHUNK_HEIGHT } from '@nerima-games/mc-worldgen'
import { cancelFishing, type FishingSession, type GameplayFrameState } from '@nerima-games/mx-gameplay'
import { Effect, Option, Ref, Result, type Brand } from 'effect'
import type { DimensionChunkContext } from '../chunk-streaming'
import { initialEyeOfEnderRuntimeState } from '../eye-of-ender-runtime'
import type { OwnerBackedPlayer } from '../owner-backed-services'
import { respawnPlayer as respawnPlayerUi } from '../player-ui-h4a'
import { initialPlayerSwimmingRuntimeState } from '../player-swimming-runtime'
import { initialProjectileRuntimeState } from '../projectile-runtime'
import type { SessionPosition, SessionState } from '../session-persistence'
import { collisionBoxesOf, fitsAt, hasSupportAt, isSafePlace, nearestFloor, supportsFeet, type Point } from '../standing-place'
import { leaveSleep, validRespawnLocation, type BedRespawnLocation, type SleepRuntimeState } from '../sleep-runtime'
import type { MutableState } from '../mutable-state'

type Dimension = SessionState['dimension']
type HostRespawnContext = {
  readonly resetPrimaryAttackGesture: () => void
  readonly resetBowUse: () => void
  readonly projectile: MutableState<ReturnType<typeof initialProjectileRuntimeState>>
  readonly eyeOfEnder: MutableState<ReturnType<typeof initialEyeOfEnderRuntimeState>>
  readonly mountedVehicleId: MutableState<string | undefined>
  readonly vehicleById: (id: string) => Vehicle | undefined
  readonly vehicleService: Effect.Success<ReturnType<typeof makeVehicleService>>
  readonly localVehicleOccupant: ReturnType<typeof OccupantId>
  readonly fishingSession: MutableState<FishingSession | undefined>
  readonly fishingWater: MutableState<{ readonly dimension: Dimension; readonly position: SessionPosition } | undefined>
  readonly setFishingResult: (result: string) => void
  readonly swimmingState: MutableState<ReturnType<typeof initialPlayerSwimmingRuntimeState>>
  readonly presentSwimmingState: () => void
  readonly isMultiplayer: () => boolean
  readonly sendRespawn: () => void
  readonly gameplayState: GameplayFrameState
  readonly observedMobDrops: Pick<Array<unknown>, 'splice'>
  readonly respawnLocation: MutableState<BedRespawnLocation | null>
  readonly getDimension: (dimension: Dimension) => DimensionChunkContext
  readonly sleepState: MutableState<SleepRuntimeState>
  readonly playerId: () => string
  readonly player: OwnerBackedPlayer
  readonly initialSpawnPose: Effect.Success<OwnerBackedPlayer['pose']>
  readonly initialSpawnDimension: Effect.Success<OwnerBackedPlayer['dimension']>
  readonly random: () => number
  readonly alignActiveDimension: (dimension: Dimension) => boolean
  readonly deathDropDimension: MutableState<Dimension | undefined>
  readonly resetSimState: (enabled: boolean) => void
  readonly setInventoryOpen: (open: boolean) => void
  readonly syncTouchControls: () => void
  readonly renderPlayerUi: () => void
  readonly markSessionDirty: () => void
}

type RespawnPlaceContext = Pick<HostRespawnContext, 'respawnLocation' | 'getDimension' | 'initialSpawnPose' | 'initialSpawnDimension' | 'random'>

/** Saved respawn points sit on the corner of the bed's cell, where the body reaches into the cells beside it. */
const centreOfCell = ({ x, y, z }: Point): Position =>
  worldPosition(PositionAxis(Math.floor(x) + 0.5), PositionAxis(y), PositionAxis(Math.floor(z) + 0.5))

const CELLS_AROUND = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]] as const
/** https://minecraft.wiki/w/Bed: a player stands beside a bed on a floor up to two blocks below the bed's own. */
const DEEPEST_STEP_BESIDE_BED = 2

/**
 * Reads the blocks around `centre`. An unloaded chunk says nothing about them, so it is loaded to judge.
 * It is unloaded again because chunk streaming only releases chunks it loaded.
 * None when the chunk of `centre` itself cannot be loaded; the cells of any other such chunk count as solid.
 */
const readAround = <Value>(
  chunkStore: DimensionChunkContext['chunkStore'],
  centre: Point,
  read: Effect.Effect<Value>,
): Option.Option<Value> => {
  const chunks = new Map<string, ChunkCoord>()
  for (const [dx, dz] of [[0, 0], ...CELLS_AROUND] as const) {
    const coord = chunkCoordOfBlock(blockPosition(
      BlockAxis(Math.floor(centre.x) + dx), BlockAxis(Math.floor(centre.y)), BlockAxis(Math.floor(centre.z) + dz),
    ))
    chunks.set(chunkKeyOf(coord), coord)
  }
  const [home] = chunks.values()
  const borrowed: Array<ChunkCoord> = []
  return Effect.runSync(Effect.gen(function* () {
    for (const coord of chunks.values()) {
      if (yield* chunkStore.isLoaded(coord)) continue
      const loaded = yield* Effect.result(chunkStore.load(coord))
      if (Result.isSuccess(loaded)) {
        borrowed.push(coord)
        continue
      }
      console.warn('[mc-compose] a chunk around the respawn point could not be loaded', loaded.failure)
      if (coord === home) return Option.none()
    }
    return Option.some(yield* read)
  }).pipe(Effect.ensuring(Effect.suspend(() =>
    Effect.orDie(Effect.forEach(borrowed, (coord) => chunkStore.unload(coord), { discard: true })),
  ))))
}

const standingPlaceAtBed = (
  chunkStore: DimensionChunkContext['chunkStore'],
  { position, bedPosition: bed }: BedRespawnLocation,
): Effect.Effect<Position | undefined> => Effect.gen(function* () {
  const boxes = collisionBoxesOf(chunkStore)
  const above = centreOfCell(position)
  if (yield* isSafePlace(chunkStore, boxes, above)) return above
  for (const [dx, dz] of CELLS_AROUND) {
    const [x, z] = [bed.x + dx, bed.z + dz]
    if ((yield* boxes.read(x, bed.y, z)).length > 0) continue
    for (let y: number = bed.y; y >= bed.y - DEEPEST_STEP_BESIDE_BED; y -= 1) {
      const beside = centreOfCell({ x, y, z })
      if (supportsFeet(yield* boxes.read(x, y - 1, z), beside) && (yield* isSafePlace(chunkStore, boxes, beside))) return beside
    }
  }
  return undefined
})

/**
 * The saved bed with the place to stand at it, or null when the bed is gone or has no safe place around it.
 * A bed in a chunk that cannot be loaded is `unread`: it may still be there.
 */
const usableBed = (context: RespawnPlaceContext): Result.Result<BedRespawnLocation | 'unread' | null, BlockRegistryResolutionFailure> => {
  const saved = context.respawnLocation.get()
  if (saved === null) return Result.succeed(null)
  const { chunkStore } = context.getDimension(saved.dimension)
  return Option.getOrElse(readAround(chunkStore, saved.bedPosition, Effect.gen(function* () {
    const usable = validRespawnLocation(saved, ({ bedPosition }) => {
      const reading = Effect.runSync(chunkStore.getBlock(bedPosition))
      return reading._tag === 'Block'
        ? Result.map(blockTypeOfId(reading.block), (type) => type === 'bed')
        : Result.succeed(false)
    })
    if (Result.isFailure(usable)) return Result.fail(usable.failure)
    const position = usable.success === null ? undefined : yield* standingPlaceAtBed(chunkStore, usable.success)
    return Result.succeed(position === undefined ? null : { ...saved, position })
  })), () => Result.succeed('unread' as const))
}

/**
 * The world spawn, moved to the nearest safe floor in its column, or else in a column beside it.
 * Without any, the player is lifted until the body is clear of blocks.
 */
const worldSpawnPlace = (context: RespawnPlaceContext): Position => {
  const spawn = context.initialSpawnPose.feetPosition
  const { chunkStore } = context.getDimension(context.initialSpawnDimension)
  return Option.getOrElse(readAround(chunkStore, spawn, Effect.gen(function* () {
    const boxes = collisionBoxesOf(chunkStore)
    if ((yield* hasSupportAt(boxes, spawn)) && (yield* isSafePlace(chunkStore, boxes, spawn))) return spawn
    for (const [dx, dz] of [[0, 0], ...CELLS_AROUND] as const) {
      const [x, z] = [Math.floor(spawn.x) + dx, Math.floor(spawn.z) + dz]
      const floorY = yield* nearestFloor((y) => Effect.gen(function* () {
        return supportsFeet(yield* boxes.read(x, y, z), centreOfCell({ x, y: y + 1, z }))
          && (yield* isSafePlace(chunkStore, boxes, centreOfCell({ x, y: y + 1, z })))
      }), Math.floor(spawn.y), CHUNK_HEIGHT)
      if (floorY !== undefined) return centreOfCell({ x, y: floorY + 1, z })
    }
    let place: Position = spawn
    while (place.y < CHUNK_HEIGHT && !(yield* fitsAt(boxes, place))) place = centreOfCell({ ...place, y: place.y + 1 })
    return place
  })), () => spawn)
}

const scatteredWorldSpawn = (context: RespawnPlaceContext): Position => {
  const spawn = context.initialSpawnPose.feetPosition
  const { chunkStore } = context.getDimension(context.initialSpawnDimension)
  const width = 21
  const count = width * width
  const start = Math.floor(context.random() * count)
  const borrowed: ChunkCoord[] = []
  const unavailable = new Set<string>()
  const place = Effect.runSync(Effect.gen(function* () {
    const boxes = collisionBoxesOf(chunkStore)
    for (let offset = 0; offset < count; offset += 1) {
      const index = (start + offset) % count
      const x = Math.floor(spawn.x) + Math.floor(index / width) - 10
      const z = Math.floor(spawn.z) + index % width - 10
      const coord = chunkCoordOfBlock(blockPosition(BlockAxis(x), BlockAxis(Math.floor(spawn.y)), BlockAxis(z)))
      const key = chunkKeyOf(coord)
      if (unavailable.has(key)) continue
      if (!(yield* chunkStore.isLoaded(coord))) {
        const loaded = yield* Effect.result(chunkStore.load(coord))
        if (Result.isFailure(loaded)) {
          console.warn('[mc-compose] a chunk around the respawn point could not be loaded', loaded.failure)
          unavailable.add(key)
          continue
        }
        borrowed.push(coord)
      }
      for (let y = CHUNK_HEIGHT - 1; y >= 0; y -= 1) {
        const reading = yield* chunkStore.getBlock(blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z)))
        if (reading._tag !== 'Block') break
        const type = Result.getOrThrow(blockTypeOfId(reading.block))
        if (type === 'water' || type === 'lava') break
        if (type === 'air') continue
        const floor = yield* boxes.read(x, y, z)
        const feet = centreOfCell({ x, y: y + 1, z })
        if (!supportsFeet(floor, feet)) continue
        if (yield* isSafePlace(chunkStore, boxes, feet)) return feet
        break
      }
    }
    return undefined
  }).pipe(Effect.ensuring(Effect.suspend(() =>
    Effect.orDie(Effect.forEach(borrowed, (coord) => chunkStore.unload(coord), { discard: true })),
  ))))
  return place ?? worldSpawnPlace(context)
}

/** Where the End's exit portal puts a player: at their bed, or at the world spawn without a usable one. */
export const respawnFeetPosition = (context: RespawnPlaceContext): Result.Result<Position, BlockRegistryResolutionFailure> =>
  Result.map(usableBed(context), (bed) => bed === null || bed === 'unread' ? scatteredWorldSpawn(context) : bed.position)

// A respawn is a UI action with no caller to return to; a failed bed check
// leaves the player dead and is reported like a failed screenshot capture.
export const createHostRespawn = (context: HostRespawnContext): (() => void) => () => {
  const bed = usableBed(context)
  const bedUnread = Result.isSuccess(bed) && bed.success === 'unread'
  const respawned = respawnPlayerUi({
    resetPrimaryAttackGesture: context.resetPrimaryAttackGesture,
    resetBowUse: context.resetBowUse,
    resetProjectileStates: () => {
      context.projectile.set(initialProjectileRuntimeState())
      context.eyeOfEnder.set(initialEyeOfEnderRuntimeState())
    },
    unmountVehicle: () => {
      const mountedVehicleId = context.mountedVehicleId.get()
      if (mountedVehicleId !== undefined) {
        const vehicle = context.vehicleById(mountedVehicleId)
        if (vehicle !== undefined) Effect.runSync(context.vehicleService.dismount(vehicle.id, context.localVehicleOccupant))
        context.mountedVehicleId.set(undefined)
      }
    },
    cancelFishing: () => {
      const fishingSession = context.fishingSession.get()
      if (fishingSession !== undefined) cancelFishing(fishingSession)
      context.fishingSession.set(undefined)
      context.fishingWater.set(undefined)
      context.setFishingResult('idle')
    },
    resetSwimming: () => {
      context.swimmingState.set(initialPlayerSwimmingRuntimeState())
      context.presentSwimmingState()
    },
    respawnVitals: () => {
      if (!context.isMultiplayer()) Effect.runSync(context.gameplayState.survivalHunger.respawn)
      else context.sendRespawn()
    },
    clearGameplayDeathState: () => {
      Effect.runSync(Ref.set(context.gameplayState.hostileContactCooldowns, new Map()))
      Effect.runSync(Ref.set(context.gameplayState.playerDamages, []))
      Effect.runSync(Ref.set(context.gameplayState.spawnAttempts, []))
      Effect.runSync(Ref.set(context.gameplayState.mobDrops, []))
      context.observedMobDrops.splice(0)
    },
    validRespawnLocation: () => Result.map(bed, (usable) => usable === 'unread' ? null : usable),
    clearRespawnLocation: () => { if (!bedUnread) context.respawnLocation.set(null) },
    leaveSleep: () => { context.sleepState.set(leaveSleep(context.sleepState.get(), context.playerId())) },
    restorePlayerForRespawn: (validRespawn) => {
      const respawnDimension = validRespawn?.dimension ?? context.initialSpawnDimension
      const respawnPose = validRespawn === null
        ? { ...context.initialSpawnPose, feetPosition: scatteredWorldSpawn(context) }
        : { ...context.initialSpawnPose, feetPosition: validRespawn.position }
      Effect.runSync(context.player.restore(respawnPose, respawnDimension))
      context.alignActiveDimension(respawnDimension)
    },
    clearDeathDropDimension: () => { context.deathDropDimension.set(undefined) },
    resetSimState: context.resetSimState,
    setInventoryOpen: context.setInventoryOpen,
    syncTouchControls: context.syncTouchControls,
    renderPlayerUi: context.renderPlayerUi,
    markSessionDirty: context.markSessionDirty,
  })
  if (Result.isFailure(respawned)) console.error('[mc-compose] respawn failed', respawned.failure)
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


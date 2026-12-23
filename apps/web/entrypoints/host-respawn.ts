import { BlockAxis, blockPosition, chunkCoordOfBlock, PositionAxis, position as worldPosition, blockTypeOfId } from '@nerima-games/mc-kernel'
import { makeVehicleService, OccupantId, type Vehicle } from '@nerima-games/mc-sim'
import { cancelFishing, type FishingSession, type GameplayFrameState } from '@nerima-games/mx-gameplay'
import { Effect, Ref, Result, type Brand } from 'effect'
import type { DimensionChunkContext } from '../chunk-streaming'
import { initialEyeOfEnderRuntimeState } from '../eye-of-ender-runtime'
import type { OwnerBackedPlayer } from '../owner-backed-services'
import { respawnPlayer as respawnPlayerUi } from '../player-ui-h4a'
import { initialPlayerSwimmingRuntimeState } from '../player-swimming-runtime'
import { initialProjectileRuntimeState } from '../projectile-runtime'
import type { SessionPosition, SessionState } from '../session-persistence'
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
  readonly alignActiveDimension: (dimension: Dimension) => boolean
  readonly deathDropDimension: MutableState<Dimension | undefined>
  readonly resetSimState: (enabled: boolean) => void
  readonly setInventoryOpen: (open: boolean) => void
  readonly syncTouchControls: () => void
  readonly renderPlayerUi: () => void
  readonly markSessionDirty: () => void
}

// A respawn is a UI action with no caller to return to; a failed bed check
// leaves the player dead and is reported like a failed screenshot capture.
export const createHostRespawn = (context: HostRespawnContext): (() => void) => () => {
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
    validRespawnLocation: () => validRespawnLocation(context.respawnLocation.get(), (location) => {
      const { chunkStore } = context.getDimension(location.dimension)
      const coord = chunkCoordOfBlock(location.bedPosition)
      // An unloaded chunk says nothing about the bed, so load it to judge. It is
      // unloaded again because chunk streaming only releases chunks it loaded.
      const reading = Effect.runSync(Effect.gen(function* () {
        const resident = yield* chunkStore.isLoaded(coord)
        if (!resident) yield* chunkStore.load(coord)
        const block = yield* chunkStore.getBlock(location.bedPosition)
        if (!resident) yield* chunkStore.unload(coord)
        return block
      }))
      return reading._tag === 'Block'
        ? Result.map(blockTypeOfId(reading.block), (type) => type === 'bed')
        : Result.succeed(false)
    }),
    clearRespawnLocation: () => { context.respawnLocation.set(null) },
    leaveSleep: () => { context.sleepState.set(leaveSleep(context.sleepState.get(), context.playerId())) },
    restorePlayerForRespawn: (validRespawn) => {
      const respawnDimension = validRespawn?.dimension ?? context.initialSpawnDimension
      const respawnPose = validRespawn === null
        ? context.initialSpawnPose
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


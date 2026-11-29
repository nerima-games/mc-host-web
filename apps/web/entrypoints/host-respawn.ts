import { blockTypeOfId } from '@nerima-games/mc-kernel'
import { makeVehicleService, OccupantId, type Vehicle } from '@nerima-games/mc-sim'
import { cancelFishing, type FishingSession, type GameplayFrameState } from '@nerima-games/mx-gameplay'
import { Effect, Ref, Result } from 'effect'
import type { DimensionChunkContext } from '../chunk-streaming'
import { initialEyeOfEnderRuntimeState } from '../eye-of-ender-runtime'
import type { OwnerBackedPlayer } from '../owner-backed-services'
import { respawnPlayer as respawnPlayerUi } from '../player-ui-h4a'
import { initialPlayerSwimmingRuntimeState } from '../player-swimming-runtime'
import { initialProjectileRuntimeState } from '../projectile-runtime'
import type { SessionPosition, SessionState } from '../session-persistence'
import { leaveSleep, validRespawnLocation, type BedRespawnLocation, type SleepRuntimeState } from '../sleep-runtime'
import type { MutableState } from '../tick/h5a-context'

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
      const dimension = context.getDimension(location.dimension)
      const reading = Effect.runSync(dimension.chunkStore.getBlock(location.bedPosition))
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

import { StackCount, blockIdOf, itemStack, type BlockId } from '@nerima-games/mc-kernel'
import { castFishing } from '@nerima-games/mx-gameplay'
import { Effect, Option, Ref, Result } from 'effect'
import { describe, expect, it, vi } from 'vitest'
import { createHostRespawn, restoreHostRespawnLocation } from '../apps/web/entrypoints/host-respawn'
import { createHostFishingState } from '../apps/web/entrypoints/host-fishing'
import { createHostVehicleState } from '../apps/web/entrypoints/host-vehicles'
import { createHostSwimmingState, initialPlayerSwimmingRuntimeState } from '../apps/web/player-swimming-runtime'
import { createHostProjectileState, initialProjectileRuntimeState } from '../apps/web/projectile-runtime'
import { createHostEyeOfEnderState, initialEyeOfEnderRuntimeState } from '../apps/web/eye-of-ender-runtime'
import { createHostSleepState, enterSleep } from '../apps/web/sleep-runtime'
import { createMutableState } from '../apps/web/mutable-state'

const makeRespawn = (bedBlock: BlockId) => {
  const projectile = createHostProjectileState()
  const eye = createHostEyeOfEnderState()
  const fishing = createHostFishingState()
  const swimming = createHostSwimmingState()
  const sleep = createHostSleepState()
  const vehicle = createHostVehicleState(Option.none())
  const bed = Result.getOrThrow(restoreHostRespawnLocation({
    dimension: 'overworld',
    position: { x: 4, y: 65, z: 8 },
  }))
  if (bed === null) throw new Error('bed fixture was not restored')
  const cast = castFishing({
    ...Result.getOrThrow(itemStack('fishing_rod', StackCount(1))),
    durability: { current: 64, max: 64 },
  }, { hasWater: true, hasSkyAccess: true, isRaining: false, isOpenWater: true }, {
    wait: 0.25, category: 0.5, item: 0.75,
  })
  if (cast._tag !== 'Cast') throw new Error('fishing fixture failed to cast')
  projectile.projectileRuntimeState.set({ ...initialProjectileRuntimeState(), nextId: 4 })
  eye.eyeOfEnderRuntimeState.set({ ...initialEyeOfEnderRuntimeState(), nextId: 5 })
  swimming.swimmingState.set({ ...initialPlayerSwimmingRuntimeState(), active: true })
  fishing.fishingSession.set(cast.session)
  fishing.fishingWater.set({ dimension: 'overworld', position: { x: 8, y: 64, z: 8 } })
  fishing.fishingResult.set('caught')
  vehicle.mountedVehicleId.set('v:1')
  sleep.respawnLocation.set(bed)
  sleep.sleepRuntimeState.set(enterSleep(enterSleep(sleep.sleepRuntimeState.get(), 'local', bed), 'remote', bed))
  const presentSwimmingState = vi.fn()
  const markSessionDirty = vi.fn()
  const restore = vi.fn(() => Effect.void)
  const dismount = vi.fn(() => Effect.void)
  const getBlock = vi.fn(() => Effect.succeed({ _tag: 'Block', block: bedBlock }))
  const context = {
    projectile: projectile.projectileRuntimeState,
    eyeOfEnder: eye.eyeOfEnderRuntimeState,
    mountedVehicleId: vehicle.mountedVehicleId,
    vehicleById: () => ({ id: 'v:1' }), vehicleService: { dismount }, localVehicleOccupant: 'local-player',
    fishingSession: fishing.fishingSession,
    fishingWater: fishing.fishingWater,
    setFishingResult: fishing.fishingResult.set,
    swimmingState: swimming.swimmingState,
    respawnLocation: sleep.respawnLocation,
    sleepState: sleep.sleepRuntimeState,
    deathDropDimension: createMutableState(undefined),
    gameplayState: {
      hostileContactCooldowns: Effect.runSync(Ref.make(new Map())),
      playerDamages: Effect.runSync(Ref.make([])),
      spawnAttempts: Effect.runSync(Ref.make([])),
      mobDrops: Effect.runSync(Ref.make([])),
      survivalHunger: { respawn: Effect.void },
    },
    observedMobDrops: [],
    player: { restore },
    initialSpawnPose: { feetPosition: { x: 0, y: 0, z: 0 } },
    initialSpawnDimension: 'overworld',
    getDimension: () => ({ chunkStore: { getBlock } }),
    playerId: () => 'local',
    isMultiplayer: () => false,
    resetPrimaryAttackGesture: () => {}, resetBowUse: () => {},
    presentSwimmingState, alignActiveDimension: () => true,
    resetSimState: () => {}, setInventoryOpen: () => {},
    syncTouchControls: () => {}, renderPlayerUi: () => {}, markSessionDirty,
  } as unknown as Parameters<typeof createHostRespawn>[0]
  return { context, bed, projectile, eye, fishing, swimming, sleep, vehicle, presentSwimmingState, markSessionDirty, restore, dismount, getBlock }
}

describe('host respawn state', () => {
  it.each([
    { block: 'bed', valid: true },
    { block: 'stone', valid: false },
  ] as const)('resets shared states and restores the expected position when bed is $block', ({ block, valid }) => {
    const host = makeRespawn(Option.getOrThrow(blockIdOf(block)))
    createHostRespawn(host.context)()
    expect(host.getBlock).toHaveBeenCalledExactlyOnceWith(host.bed.bedPosition)
    expect(host.projectile.projectileRuntimeState.get()).toEqual(initialProjectileRuntimeState())
    expect(host.eye.eyeOfEnderRuntimeState.get()).toEqual(initialEyeOfEnderRuntimeState())
    expect(host.swimming.swimmingState.get()).toEqual(initialPlayerSwimmingRuntimeState())
    expect(host.fishing.fishingSession.get()).toBeUndefined()
    expect(host.fishing.fishingWater.get()).toBeUndefined()
    expect(host.fishing.fishingResult.get()).toBe('idle')
    expect(host.vehicle.mountedVehicleId.get()).toBeUndefined()
    expect(host.dismount).toHaveBeenCalledExactlyOnceWith('v:1', 'local-player')
    expect(host.sleep.sleepRuntimeState.get().sleepers.map(({ playerId }) => playerId)).toEqual(['remote'])
    expect(host.sleep.respawnLocation.get()).toEqual(valid ? host.bed : null)
    expect(host.restore).toHaveBeenCalledExactlyOnceWith(
      { feetPosition: valid ? host.bed.position : { x: 0, y: 0, z: 0 } }, 'overworld',
    )
    expect(host.presentSwimmingState).toHaveBeenCalledOnce()
    expect(host.markSessionDirty).toHaveBeenCalledOnce()
  })
})

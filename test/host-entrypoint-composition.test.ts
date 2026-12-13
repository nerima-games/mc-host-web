import { AngleRadians, BlockAxis, MonotonicTimeSecs, PositionAxis, blockPosition, position } from '@nerima-games/mc-kernel'
import { makeGameplayFrameState } from '@nerima-games/mx-gameplay'
import { OccupantId } from '@nerima-games/mc-sim'
import { Effect, Option, Scope } from 'effect'
import { describe, expect, it, vi } from 'vitest'
import { createHostDragonState, createHostEndPortalState, createHostWitherState } from '../apps/web/entrypoints/host-game-events'
import { createHostFrameBoundary, createHostFrameState } from '../apps/web/entrypoints/host-frame'
import { readHostBlockAt } from '../apps/web/entrypoints/host-dimension'
import { createHostQaFrameBoundary } from '../apps/web/entrypoints/host-qa'
import { createHostDialogPredicates, createHostDialogState, createHostInventoryInteractionState, createHostStorageFocusState, restoreHostWorkstations } from '../apps/web/entrypoints/host-workstations'
import { createHostSleepState } from '../apps/web/sleep-runtime'
import { createHostInputState } from '../apps/web/entrypoints/host-input'
import { createHostRedstoneState } from '../apps/web/entrypoints/host-redstone'
import { createHostVehicleState, createHostVehicles } from '../apps/web/entrypoints/host-vehicles'
import { createHostFishingState } from '../apps/web/entrypoints/host-fishing'
import { createHostSwimmingState } from '../apps/web/player-swimming-runtime'
import { createHostProjectileState } from '../apps/web/projectile-runtime'
import { createHostEyeOfEnderState } from '../apps/web/eye-of-ender-runtime'
import { createH5aOwnedState, createH5bOwnedState, createH5cOwnedState } from '../apps/web/entrypoints/host-tick-wiring'
import { closeHostGameplayScope, createHostScopeOwner } from '../apps/web/entrypoints/host-preview'
import { createHostDirtyMarker } from '../apps/web/entrypoints/host-save-snapshot'
import { createCrosshairRenderer } from '../apps/web/player-ui-h4a'

describe('host entrypoint composition', () => {
  it('fails boot before creating sleep state when saved coordinates are invalid', () => {
    const failBoot = vi.fn()
    const metadata = { customNames: new Map(), enchantedItems: new Map(), containerMetadataLocation: () => undefined }
    const loaded = Option.some({
      state: { workstations: { respawn: { dimension: 'overworld', position: { x: Infinity, y: 65, z: 8 } } } },
    }) as unknown as Parameters<typeof restoreHostWorkstations>[0]

    expect(restoreHostWorkstations(loaded, metadata, failBoot)).toBeUndefined()
    expect(failBoot).toHaveBeenCalledOnce()
    expect(failBoot.mock.calls[0]?.[0]).toBe('respawn location decoding failed')
  })

  it('waits for owned scope finalizers and closes them only once', async () => {
    const scope = Effect.runSync(Scope.make())
    const cleanup = vi.fn()
    Effect.runSync(Scope.addFinalizer(scope, Effect.sync(cleanup)))
    const owner = createHostScopeOwner(scope)
    expect(cleanup).not.toHaveBeenCalled()
    const closing = owner.closeIfOwned()
    expect(closing).toBeInstanceOf(Promise)
    await closing
    expect(cleanup).toHaveBeenCalledOnce()
    await owner.closeIfOwned()
    expect(cleanup).toHaveBeenCalledOnce()
  })

  it('reads dialog and pause state each time pointer lock is requested', () => {
    const dialogs = createHostDialogState()
    let paused = false
    const predicates = createHostDialogPredicates(dialogs, () => paused)
    expect(predicates.allowsPointerLock()).toBe(true)
    dialogs.tradeOpen.set(true)
    expect(predicates.uiModalOpen()).toBe(true)
    expect(predicates.allowsPointerLock()).toBe(false)
    dialogs.tradeOpen.set(false)
    paused = true
    expect(predicates.uiModalOpen()).toBe(false)
    expect(predicates.allowsPointerLock()).toBe(false)
    paused = false
    expect(predicates.allowsPointerLock()).toBe(true)
  })

  it('falls back to world seed only when no saved enchantment seed exists', () => {
    const metadata = { customNames: new Map(), enchantedItems: new Map(), containerMetadataLocation: () => undefined }
    const failBoot = vi.fn()
    const none = restoreHostWorkstations(Option.none(), metadata, failBoot)
    expect(none?.enchantmentSeed(42)).toBe(42)
    const loaded = Option.some({
      state: { workstations: { enchantmentSeed: 0, respawn: { dimension: 'overworld', position: { x: 4, y: 65, z: 8 } } } },
    }) as unknown as Parameters<typeof restoreHostWorkstations>[0]
    const restored = restoreHostWorkstations(loaded, metadata, failBoot)
    expect(restored?.enchantmentSeed(42)).toBe(0)
    if (restored === undefined) throw new Error('workstations were not restored')
    const sleep = createHostSleepState(restored.respawnLocation)
    expect(sleep.respawnLocation.get()).toEqual({ dimension: 'overworld', position: { x: 4, y: 65, z: 8 }, bedPosition: { x: 4, y: 64, z: 8 } })
    expect(failBoot).not.toHaveBeenCalled()
  })

  it('does not close a scope after preview has taken ownership', async () => {
    const scope = Effect.runSync(Scope.make())
    const cleanup = vi.fn()
    Effect.runSync(Scope.addFinalizer(scope, Effect.sync(cleanup)))
    const owner = createHostScopeOwner(scope)
    owner.relinquish()
    expect(owner.closeIfOwned()).toBeUndefined()
    expect(cleanup).not.toHaveBeenCalled()
    await closeHostGameplayScope(scope)
    expect(cleanup).toHaveBeenCalledOnce()
  })

  it('keeps a dirty callback captured before its implementation is installed', () => {
    const marker = createHostDirtyMarker()
    const captured = marker.mark
    const save = vi.fn()
    captured()
    marker.install(save)
    captured()
    expect(save).toHaveBeenCalledOnce()
  })

  it('reads the default crosshair clock only when no time is supplied', () => {
    const dialogs = createHostDialogState()
    const draw = vi.fn()
    const readClock = vi.fn(() => MonotonicTimeSecs(1))
    const render = createCrosshairRenderer({
      crosshair: { render: draw },
      getPaused: () => false,
      ...dialogs,
      getMiningProgress: () => null,
      getLastHitAtSecs: () => undefined,
    }, readClock)
    render()
    render(MonotonicTimeSecs(2))
    expect(readClock).toHaveBeenCalledOnce()
    expect(draw).toHaveBeenCalledTimes(2)
  })

  it('draws the crosshair pulse from the hit time held in the shared input state', () => {
    const input = createHostInputState()
    const draw = vi.fn()
    const render = createCrosshairRenderer({
      crosshair: { render: draw },
      getPaused: () => false,
      ...createHostDialogState(),
      getMiningProgress: input.miningProgress.get,
      getLastHitAtSecs: input.lastMeleeHitAtSecs.get,
    }, () => MonotonicTimeSecs(10))
    render()
    input.lastMeleeHitAtSecs.set(9.95)
    render()
    expect(draw.mock.calls.map(([viewModel]) => (viewModel as { hit: boolean }).hit)).toEqual([false, true])
  })

  it('projects a chunk block read without coupling to the player UI', () => {
    const read = vi.fn(() => Effect.succeed({ _tag: 'Block' as const, block: 7 }))
    const store = { getBlock: read } as unknown as Parameters<typeof readHostBlockAt>[0]
    const cell = blockPosition(BlockAxis(1), BlockAxis(2), BlockAxis(3))
    expect(Effect.runSync(readHostBlockAt(store, cell))).toEqual({ _tag: 'Block', block: 7 })
    expect(read).toHaveBeenCalledExactlyOnceWith(cell)
    const unavailable = { getBlock: () => Effect.succeed({ _tag: 'Unavailable' as const }) } as unknown as Parameters<typeof readHostBlockAt>[0]
    expect(Effect.runSync(readHostBlockAt(unavailable, cell))).toEqual({ _tag: 'Unavailable' })
  })

  it('shares the owning state references across all tick contexts', async () => {
    const loaded = Option.none()
    const input = createHostInputState()
    const dialogs = createHostDialogState()
    const frame = createHostFrameState()
    const redstone = createHostRedstoneState(loaded)
    const inventory = createHostInventoryInteractionState()
    const vehicle = createHostVehicleState(loaded)
    const swimming = createHostSwimmingState()
    const fishing = createHostFishingState()
    const sleep = createHostSleepState()
    const end = createHostEndPortalState(loaded)
    const wither = createHostWitherState(loaded)
    const projectile = createHostProjectileState()
    const eye = createHostEyeOfEnderState()
    const gameplay = await Effect.runPromise(makeGameplayFrameState)
    const dragon = createHostDragonState(gameplay.enderDragonEncounter.snapshot, () => false)

    const h5a = createH5aOwnedState({ input, dialogs, frame, redstone, inventory, vehicle, swimming, fishing })
    const h5b = createH5bOwnedState({ input, wither, dragon, projectile, eye })
    const h5c = createH5cOwnedState({ frame, fishing, vehicle, sleep, end })
    h5a.fishingWater.set({ dimension: 'overworld', position: { x: 1, y: 2, z: 3 } })
    h5b.miningProgress.set(null)
    h5c.mountedVehicleId.set('v:1')
    h5a.redstoneDirty.set(false)
    expect(fishing.fishingWater.get()?.position).toEqual({ x: 1, y: 2, z: 3 })
    expect(h5a.fishingWater).toBe(fishing.fishingWater)
    expect(h5b.miningProgress).toBe(input.miningProgress)
    expect(h5b.lastMeleeHitAtSecs).toBe(input.lastMeleeHitAtSecs)
    expect(vehicle.mountedVehicleId.get()).toBe('v:1')
    expect(redstone.redstoneDirty.get()).toBe(false)
    expect(h5c.sleepRuntimeState).toBe(sleep.sleepRuntimeState)
    expect(h5c.dragonEggRewarded).toBe(end.dragonEggRewarded)
  })

  it('uses the same mounted state for authoritative vehicle updates', () => {
    const loaded = Option.none()
    const state = createHostVehicleState(loaded)
    let player: string | undefined
    const host = createHostVehicles({ loadedSession: loaded, state, getMultiplayerPlayer: () => player })
    const spawned = Effect.runSync(host.vehicleService.spawn('boat', 'overworld', position(PositionAxis(1), PositionAxis(2), PositionAxis(3)), AngleRadians(0)))
    state.mountedVehicleId.set(String(spawned.id))
    host.applyAuthoritativeVehicle({
      entity: { entityId: spawned.id, occupant: null, at: { x: 1, y: 2, z: 3 } },
      occupant: undefined,
    } as unknown as Parameters<typeof host.applyAuthoritativeVehicle>[0])
    expect(state.mountedVehicleId.get()).toBeUndefined()
    expect(host.vehicleById(String(spawned.id))?.occupant).toBeUndefined()

    const updateOccupant = (occupant: string): void => {
      host.applyAuthoritativeVehicle({
        entity: { entityId: spawned.id, occupant, at: { x: 1, y: 2, z: 3 } },
        occupant: OccupantId(occupant),
      } as unknown as Parameters<typeof host.applyAuthoritativeVehicle>[0])
    }
    updateOccupant('peer')
    expect(state.mountedVehicleId.get()).toBeUndefined()
    expect(host.vehicleById(String(spawned.id))?.occupant).toBe('peer')
    player = 'peer'
    updateOccupant('peer')
    expect(state.mountedVehicleId.get()).toBe(String(spawned.id))

    player = 'other-peer'
    state.mountedVehicleId.set(undefined)
    updateOccupant('peer')
    expect(state.mountedVehicleId.get()).toBeUndefined()
    updateOccupant('other-peer')
    expect(state.mountedVehicleId.get()).toBe(String(spawned.id))
    expect(host.vehicleById(String(spawned.id))?.occupant).toBe('other-peer')
    host.applyAuthoritativeVehicle({
      entity: { entityId: spawned.id, occupant: null, at: { x: 1, y: 2, z: 3 } },
      occupant: undefined,
    } as unknown as Parameters<typeof host.applyAuthoritativeVehicle>[0])
    expect(state.mountedVehicleId.get()).toBeUndefined()
    expect(host.vehicleById(String(spawned.id))?.occupant).toBe('other-peer')
  })

  it('reads the live authoritative dragon after multiplayer becomes active', async () => {
    const gameplay = await Effect.runPromise(makeGameplayFrameState)
    let multiplayer = false
    const dragon = createHostDragonState(gameplay.enderDragonEncounter.snapshot, () => multiplayer)
    const original = dragon.snapshot()
    dragon.authoritative.set({ ...original, phase: 'dead', health: 0 })
    expect(dragon.snapshot()).toEqual(original)
    multiplayer = true
    expect(dragon.snapshot()).toMatchObject({ phase: 'dead', health: 0 })
  })

  it('gives QA a result from work executed at the frame boundary', async () => {
    const { frameBoundary } = createHostFrameBoundary()
    const qa = createHostQaFrameBoundary(frameBoundary, vi.fn(), vi.fn())
    const callback = vi.fn(() => 'done')
    const result = qa.atFrameBoundary(callback)
    await Effect.runPromise(frameBoundary.frame(Effect.void))
    expect(await result).toBe('done')
    expect(callback).toHaveBeenCalledOnce()
  })

  it('keeps inventory and storage focus state independent', () => {
    const inventory = createHostInventoryInteractionState()
    const storage = createHostStorageFocusState()
    inventory.selectedHotbarIndex.set(4)
    storage.chestFocus.set({ region: 'chest', slot: 3 })
    expect(inventory.inventoryFocus.get()).toEqual({ kind: 'slot', region: 'hotbar', index: 0 })
    expect(storage.furnaceFocus.get()).toBe('input')
    expect(storage.chestFocus.get()).toEqual({ region: 'chest', slot: 3 })
  })
})

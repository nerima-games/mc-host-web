import { Effect, Option, Queue, Result } from 'effect'
import type { BrewingWireMessage } from '@nerima-games/mc-server/shared'
import { BrewingServiceStateSchema, CHEST_CONTAINER_CAPACITY, furnaceState, INVENTORY_SLOT_COUNT } from '@nerima-games/mc-sim'
import { GAMEPLAY_BREWING_OWNER_ID } from '@nerima-games/mx-gameplay'
import { CommandId, EntityId, PlayerId, WorldId, type NetworkMessage } from '@nerima-games/mx-multiplayer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { EpochMillis, MonotonicTimeSecs } from '@nerima-games/mc-kernel'
import { browserClock, createScreensClock } from '../apps/web/clock'

import {
  connectMultiplayer,
  createMultiplayerClient,
  makeMultiplayerChatCommand,
  makeMultiplayerCommandIds,
} from '../apps/web/multiplayer-client'
import type { PersistedFurnaceState } from '../apps/web/session-persistence'
import { makeMultiplayerClientHarness } from './helpers/multiplayer-client-harness'

describe('multiplayer client', () => {
  it('keeps lightning and player move timing on the frozen clock', async () => {
    let now = 10
    const clock = createScreensClock({
      monotonicSecs: Effect.sync(() => MonotonicTimeSecs(now)),
      wallClockEpochMillis: Effect.sync(() => EpochMillis(now * 1000)),
    })
    const original = Object.getOwnPropertyDescriptor(browserClock, 'monotonicSecs')!
    Object.defineProperty(browserClock, 'monotonicSecs', { ...original, value: clock.clock.monotonicSecs })
    try {
      const harness = await makeMultiplayerClientHarness()
      const multiplayer = Option.getOrThrow(Option.fromNullishOr(harness.context.multiplayer))
      const outbound = vi.spyOn(multiplayer.host, 'enqueueOutbound')
      Effect.runSync(clock.freeze())
      now += 5
      Effect.runSync(clock.unfreeze())
      harness.deliver({ _tag: 'LightningStrikeDelta', revision: 1, world: OVERWORLD, at: { x: 1, y: 64, z: 2 } })
      harness.deliver({ _tag: 'PlayerMove', player: harness.localPlayer, world: OVERWORLD, at: { x: 1, y: 64, z: 2 }, facing: { yawRadians: 0, pitchRadians: 0 } })
      expect(harness.context.state.authoritativeLightning?.expiresAtSecs).toBeCloseTo(10.35)
      expect(harness.context.state.lastPlayerMoveSentAt).toBe(10)
      harness.client.enqueueMultiplayerPlayerMove(Effect.runSync(clock.clock.monotonicSecs))
      expect(outbound).not.toHaveBeenCalled()
      now += 1.01
      harness.client.enqueueMultiplayerPlayerMove(Effect.runSync(clock.clock.monotonicSecs))
      expect(outbound).toHaveBeenCalledWith(expect.objectContaining({ _tag: 'PlayerMove' }))
      expect(Effect.runSync(clock.clock.monotonicSecs)).toBeGreaterThan(harness.context.state.authoritativeLightning!.expiresAtSecs)
    } finally {
      Object.defineProperty(browserClock, 'monotonicSecs', original)
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
    }
  })
  it('records unsupported brewing without replacing other rejections and keeps the server revision', async () => {
    const harness = await makeMultiplayerClientHarness()
    const multiplayer = Option.getOrThrow(Option.fromNullishOr(harness.context.multiplayer))
    const brewingInbound = Effect.runSync(Queue.unbounded<BrewingWireMessage>())
    const client = createMultiplayerClient({
      ...harness.context,
      multiplayer: { ...multiplayer, transport: { ...multiplayer.transport, brewingInbound } },
    })
    const coordinator = harness.context.services.gameplayCommit.coordinator
    const sendBrewing = vi.spyOn(multiplayer.transport, 'sendBrewing')
    const enqueueOutbound = vi.spyOn(multiplayer.host, 'enqueueOutbound')
    const renderBrewingUi = vi.spyOn(harness.context.callbacks, 'renderBrewingUi')
    harness.context.state.brewingOpen.set(true)
    harness.context.state.activeBrewingStandAt = { x: 0, y: 64, z: 0 }
    harness.context.state.multiplayerRejection = 'inventory command rejected'
    harness.context.ui.multiplayerStatus.textContent = 'The inventory command was rejected.'
    harness.context.ui.multiplayerStatus.hidden = false
    harness.context.ui.canvas.setAttribute('data-multiplayer-rejection', 'inventory command rejected')
    const reported = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const before = Effect.runSync(coordinator.snapshot(GAMEPLAY_BREWING_OWNER_ID, BrewingServiceStateSchema))
      expect(client.brewingProtocolFailure).toBeUndefined()
      expect(client.requestBrewing()).toBe(false)
      expect(client.brewingProtocolFailure).toMatchObject({
        _tag: 'ServerProtocolUnsupported', feature: 'BrewingStand', reason: 'LegacySingleBottleState',
      })
      expect(sendBrewing).not.toHaveBeenCalled()
      expect(harness.context.state.brewingStatus).toBe('Multiplayer brewing is unsupported until the server protocol is updated.')
      expect(harness.context.state.multiplayerRejection).toBe('inventory command rejected')
      expect(harness.multiplayerStatus.textContent).toBe('The inventory command was rejected.')
      expect(harness.multiplayerStatus.hidden).toBe(false)
      expect(harness.canvasAttributes.get('data-multiplayer-rejection')).toBe('inventory command rejected')
      expect(renderBrewingUi).toHaveBeenCalledOnce()

      Effect.runSync(Queue.offer(brewingInbound, {
        _tag: 'BrewingStandDelta', world: 'overworld', at: { x: 0, y: 64, z: 0 }, revision: 1,
        state: { fuelUnits: 2, bottle: 'water_bottle', ingredient: undefined, brewing: { output: 'awkward', remainingSecs: 10 } },
      }))
      client.drainBrewingInbound()

      expect(Effect.runSync(coordinator.snapshot(GAMEPLAY_BREWING_OWNER_ID, BrewingServiceStateSchema))).toEqual(before)
      expect(Effect.runSync(coordinator.revision)).toBe(before.revision)
      expect(sendBrewing).not.toHaveBeenCalled()
      expect(harness.context.state.multiplayerRejection).toBe('inventory command rejected')
      expect(harness.multiplayerStatus.textContent).toBe('The inventory command was rejected.')
      expect(harness.multiplayerStatus.hidden).toBe(false)
      expect(harness.canvasAttributes.get('data-multiplayer-rejection')).toBe('inventory command rejected')
      expect(renderBrewingUi).toHaveBeenCalledTimes(2)
      expect(reported).toHaveBeenCalledOnce()
      expect(reported.mock.calls[0]?.[1]).toMatchObject({ _tag: 'ServerProtocolUnsupported', feature: 'BrewingStand' })
      expect(client.sendInventorySelection(2)).toBe(true)
      expect(enqueueOutbound).toHaveBeenLastCalledWith(expect.objectContaining({
        _tag: 'PlayerInventoryCommand', expectedRevision: 1,
      }))
    } finally {
      reported.mockRestore()
      sendBrewing.mockRestore()
      enqueueOutbound.mockRestore()
      renderBrewingUi.mockRestore()
      Effect.runSync(multiplayer.transport.close)
      Effect.runSync(Queue.shutdown(brewingInbound))
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
    }
  })

  it('keeps singleplayer connection setup inert', async () => {
    const storageEvents: Array<string> = []
    const bootErrors: Array<string> = []
    const result = await connectMultiplayer({
      sessionId: 'singleplayer-session',
      search: '?sleepPercentage=50',
      href: 'https://game.example.test/',
      getSessionStorage: () => {
        storageEvents.push('session:access')
        return {
          getItem: (key) => {
            storageEvents.push(`session:get:${key}`)
            return null
          },
          removeItem: (key) => storageEvents.push(`session:remove:${key}`),
        }
      },
      getLocalStorage: () => {
        storageEvents.push('local:access')
        return {
          getItem: (key) => {
            storageEvents.push(`local:get:${key}`)
            return null
          },
          setItem: (key, value) => storageEvents.push(`local:set:${key}:${value}`),
        }
      },
      failBoot: (message) => bootErrors.push(message),
    })

    expect(result.status).toBe('started')
    if (result.status !== 'started') return
    expect(result.multiplayer).toBeUndefined()
    expect(result.multiplayerInboundStage).toBeUndefined()
    expect(result.multiplayerOutboundStage).toBeUndefined()
    expect(storageEvents).toEqual([])
    expect(bootErrors).toEqual([])
  })

  it('builds bounded chat commands only after the multiplayer handshake', () => {
    const player = PlayerId.make('alice')
    const multiplayer = { query: { player } }

    expect(makeMultiplayerChatCommand(multiplayer, false, 'hello')).toBeUndefined()
    expect(makeMultiplayerChatCommand(undefined, true, 'hello')).toBeUndefined()
    expect(makeMultiplayerChatCommand(multiplayer, true, '   ')).toBeUndefined()
    expect(makeMultiplayerChatCommand(multiplayer, true, '  hello  ')).toEqual({
      _tag: 'Chat',
      player,
      text: 'hello',
    })
    expect(makeMultiplayerChatCommand(multiplayer, true, ` ${'x'.repeat(300)} `)).toEqual({
      _tag: 'Chat',
      player,
      text: 'x'.repeat(256),
    })
  })

  it('keeps command ids scoped to the page session and request kind', () => {
    const ids = makeMultiplayerCommandIds('session-1', (value) => value)

    expect(ids.commandIdFor('facility', 4)).toBe('facility-session-1-4')
    expect(ids.requestIdFor('craft', 9)).toBe('craft-session-1-9')
  })
})

type InventoryState = Extract<NetworkMessage, { readonly _tag: 'PlayerInventoryDelta' }>['state']
type AuthoritativeSnapshotMessage = Extract<NetworkMessage, { readonly _tag: 'AuthoritativeSnapshot' }>
type VehicleEntityState = Extract<Extract<NetworkMessage, { readonly _tag: 'EntityUpdateDelta' }>['entity'], { readonly _tag: 'vehicle' }>

const OVERWORLD = WorldId.make('overworld')
const NETHER = WorldId.make('nether')
const UNKNOWN_ITEM = 'not_a_real_item'

const inventoryWith = (first: InventoryState['slots'][number]): InventoryState => ({
  selectedSlot: 0,
  slots: [first, ...Array.from({ length: INVENTORY_SLOT_COUNT - 1 }, () => null)],
})

const chest = (
  containerId: string,
  first: NonNullable<AuthoritativeSnapshotMessage['containers'][number]['slots'][number]>,
): AuthoritativeSnapshotMessage['containers'][number] => ({
  containerId,
  kind: 'chest',
  slots: [first, ...Array.from({ length: CHEST_CONTAINER_CAPACITY - 1 }, () => null)],
})

const emptyFurnace = (): ReturnType<typeof furnaceState> => furnaceState({
  station: 'furnace',
  input: undefined,
  fuel: undefined,
  output: undefined,
  fuelTimeRemainingSecs: 0,
  fuelTimeTotalSecs: 0,
  cookProgressSecs: 0,
})

const authoritativeSnapshot = (
  localPlayer: PlayerId,
  furnaces: AuthoritativeSnapshotMessage['furnaces'],
): AuthoritativeSnapshotMessage => ({
  _tag: 'AuthoritativeSnapshot',
  revision: 3,
  world: OVERWORLD,
  vitals: [{ player: localPlayer, state: { health: 5, hunger: 3, experience: 7 } }],
  inventories: [],
  villagerTrades: [],
  timeWeather: { timeOfDay: 6_000, weather: 'thunder' },
  containers: [],
  furnaces,
})

describe('multiplayer client server-state rejection', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('leaves the inventory, the pending craft and the pending inventory command alone for an unknown item', async () => {
    const harness = await makeMultiplayerClientHarness()
    harness.deliver({
      _tag: 'PlayerInventoryDelta',
      revision: 1,
      world: OVERWORLD,
      player: harness.localPlayer,
      state: inventoryWith({ item: 'stone', count: 3 }),
    })
    expect(harness.canvasAttributes.get('data-multiplayer-revision')).toBe('1')
    const storageBefore = Effect.runSync(harness.world.inventory.storageSnapshot)
    expect(storageBefore.inventory.slots[0]).toMatchObject({ item: 'stone', count: 3 })

    harness.context.state.pendingCrafting = { commandId: 'craft-pending', acceptedRevision: 4 }
    expect(harness.client.sendInventoryCommand({ _tag: 'select-slot', slot: 2 })).toBe(true)
    harness.deliver({
      _tag: 'AuthoritativeCommandAccepted',
      commandId: harness.commandIds.commandIdFor('inventory', 1),
      revision: 4,
      world: OVERWORLD,
    })

    harness.deliver({
      _tag: 'PlayerInventoryDelta',
      revision: 4,
      world: OVERWORLD,
      player: harness.localPlayer,
      state: inventoryWith({ item: UNKNOWN_ITEM, count: 1 }),
    })

    expect(Effect.runSync(harness.world.inventory.storageSnapshot)).toEqual(storageBefore)
    expect(harness.context.state.pendingCrafting).toEqual({ commandId: 'craft-pending', acceptedRevision: 4 })
    expect(harness.calls.confirmCraftOnce).toBe(0)
    // The accepted inventory command is still waiting for its delta.
    expect(harness.client.sendInventoryCommand({ _tag: 'select-slot', slot: 3 })).toBe(false)
    expect(harness.context.state.multiplayerRejection).toBe('invalid inventory')
    expect(harness.multiplayerStatus.textContent).toBe('Invalid inventory from the multiplayer server was not applied.')
    expect(harness.canvasAttributes.get('data-multiplayer-rejection')).toBe('invalid inventory')
  })

  // The server counts tick 0 as sunrise; the host clock counts it as midnight.
  it.each([
    ['sunrise', 0, 0.25, false],
    ['noon', 6_000, 0.5, false],
    ['the first tick the server lets a player sleep', 12_542, 18_542 / 24_000, true],
    ['midnight', 18_000, 0, true],
  ])('applies server %s at the matching time of day on the host clock', async (_name, timeOfDay, expected, night) => {
    const harness = await makeMultiplayerClientHarness()

    harness.deliver({
      _tag: 'WorldTimeWeatherDelta',
      revision: 1,
      world: OVERWORLD,
      state: { timeOfDay, weather: 'clear' },
    })

    expect(Effect.runSync(harness.time.timeOfDay)).toBeCloseTo(expected, 10)
    expect(Effect.runSync(harness.time.isNight)).toBe(night)
  })

  it('applies neither time nor weather when the time of day is out of range', async () => {
    const harness = await makeMultiplayerClientHarness()
    const timeBefore = Effect.runSync(harness.time.snapshot)
    const weatherBefore = Effect.runSync(harness.weather.snapshot)

    harness.deliver({
      _tag: 'WorldTimeWeatherDelta',
      revision: 2,
      world: OVERWORLD,
      state: { timeOfDay: 24_000, weather: 'rain' },
    })

    expect(Effect.runSync(harness.time.snapshot)).toEqual(timeBefore)
    expect(Effect.runSync(harness.weather.snapshot)).toEqual(weatherBefore)
    expect(harness.calls.presentWeather).toEqual([])
    expect(harness.canvasAttributes.get('data-multiplayer-revision')).toBe('0')
    expect(harness.context.state.multiplayerRejection).toBe('invalid time of day')
  })

  it.each([
    ['furnace', (): NetworkMessage => ({
      _tag: 'FurnaceDelta',
      revision: 2,
      world: OVERWORLD,
      state: {
        furnaceId: JSON.stringify(['overworld', 1, 64, 2]),
        input: { item: UNKNOWN_ITEM, count: 1 },
        fuel: null,
        output: null,
        burnTicksRemaining: 0,
        cookTicks: 0,
      },
    })],
    ['villager trade', (): NetworkMessage => ({
      _tag: 'VillagerTradeDelta',
      revision: 2,
      world: OVERWORLD,
      state: {
        villagerId: 'villager-1',
        offers: [{ offerId: 'offer-1', input: [{ item: UNKNOWN_ITEM, count: 1 }], output: { item: 'emerald', count: 1 }, uses: 0, maxUses: 4 }],
      },
    })],
  ])('keeps the revision when a %s delta is rejected', async (what, message) => {
    const harness = await makeMultiplayerClientHarness()

    harness.deliver(message())

    expect(harness.canvasAttributes.get('data-multiplayer-revision')).toBe('0')
    expect(harness.context.state.multiplayerRejection).toBe(`invalid ${what}`)
    expect(harness.context.state.furnaceStates.size).toBe(0)
  })

  it('keeps the furnaces, the furnace UI, the player and the rejection when a realm transfer carries an invalid furnace', async () => {
    const harness = await makeMultiplayerClientHarness()
    const furnace = emptyFurnace()
    if (Result.isFailure(furnace)) throw new Error('the existing furnace fixture is invalid')
    const furnaceKey = JSON.stringify(['overworld', 1, 64, 2])
    const existing: PersistedFurnaceState = { dimension: 'overworld', position: { x: 1, y: 64, z: 2 }, state: furnace.success }
    harness.context.state.furnaceStates.set(furnaceKey, existing)
    harness.context.state.inventoryOpen.set(true)
    harness.context.state.inventoryMode = 'furnace'
    harness.context.state.activeFurnaceKey = furnaceKey
    const poseBefore = Effect.runSync(harness.world.player.pose)
    const vitalsBefore = Effect.runSync(harness.world.vitals.snapshot)
    const weatherBefore = Effect.runSync(harness.weather.snapshot)

    harness.deliver({
      _tag: 'RealmTransferSnapshot',
      commandId: CommandId.make('nether-portal-1'),
      player: harness.localPlayer,
      fromWorld: OVERWORLD,
      destinationWorld: NETHER,
      at: { x: 8, y: 70, z: 8 },
      facing: { yawRadians: 1, pitchRadians: 0 },
      worldSnapshot: {
        _tag: 'WorldSnapshot',
        revision: 3,
        seed: 1,
        world: NETHER,
        blocks: [],
        levers: [],
        players: [],
        poweredRails: [],
      },
      authoritativeSnapshot: authoritativeSnapshot(harness.localPlayer, [{
        furnaceId: JSON.stringify(['nether', 4, 70, 4]),
        input: { item: UNKNOWN_ITEM, count: 1 },
        fuel: null,
        output: null,
        burnTicksRemaining: 0,
        cookTicks: 0,
      }]),
    })

    expect([...harness.context.state.furnaceStates]).toEqual([[furnaceKey, existing]])
    expect(harness.context.state.activeFurnaceKey).toBe(furnaceKey)
    expect(harness.calls.setInventoryOpen).toEqual([])
    expect(Effect.runSync(harness.world.player.dimension)).toBe('overworld')
    expect(Effect.runSync(harness.world.player.pose)).toEqual(poseBefore)
    expect(Effect.runSync(harness.world.vitals.snapshot)).toEqual(vitalsBefore)
    expect(Effect.runSync(harness.weather.snapshot)).toEqual(weatherBefore)
    expect(harness.calls.alignActiveDimension).toEqual([])
    expect(harness.calls.resetSimState).toEqual([])
    expect(harness.canvasAttributes.get('data-multiplayer-revision')).toBe('0')
    expect(harness.context.state.multiplayerRejection).toBe('invalid furnace')
    expect(harness.multiplayerStatus.textContent).toBe('Invalid furnace from the multiplayer server was not applied.')
  })

  const vehicle = (occupant: PlayerId | null): VehicleEntityState => ({
    _tag: 'vehicle',
    entityId: EntityId.make('v:0'),
    at: { x: 4, y: 64, z: 4 },
    occupant,
    vehicleType: 'boat',
  })

  it.each<'EntitySpawnDelta' | 'EntityUpdateDelta'>(['EntitySpawnDelta', 'EntityUpdateDelta'])(
    'keeps the revision, the entities and the vehicles when a %s carries a blank vehicle occupant',
    async (tag) => {
      const harness = await makeMultiplayerClientHarness()
      const existing = vehicle(harness.localPlayer)
      harness.context.state.multiplayerEntities.set(existing.entityId, existing)

      harness.deliver({ _tag: tag, revision: 3, world: OVERWORLD, entity: vehicle(PlayerId.make(' ')) })

      expect(harness.canvasAttributes.get('data-multiplayer-revision')).toBe('0')
      expect(harness.context.state.multiplayerRejection).toBe('invalid vehicle occupant')
      expect([...harness.context.state.multiplayerEntities]).toEqual([[existing.entityId, existing]])
      expect(harness.calls.applyAuthoritativeVehicle).toEqual([])
    },
  )

  it('keeps the revision, the owners, the entities and the vehicles when a snapshot carries a blank vehicle occupant', async () => {
    const harness = await makeMultiplayerClientHarness()
    const existing = vehicle(harness.localPlayer)
    harness.context.state.multiplayerEntities.set(existing.entityId, existing)
    const vitalsBefore = Effect.runSync(harness.world.vitals.snapshot)
    const weatherBefore = Effect.runSync(harness.weather.snapshot)

    harness.deliver({ ...authoritativeSnapshot(harness.localPlayer, []), entities: [vehicle(PlayerId.make(' '))] })

    expect(harness.canvasAttributes.get('data-multiplayer-revision')).toBe('0')
    expect(harness.context.state.multiplayerRejection).toBe('invalid vehicle occupant')
    expect([...harness.context.state.multiplayerEntities]).toEqual([[existing.entityId, existing]])
    expect(harness.calls.applyAuthoritativeVehicle).toEqual([])
    expect(Effect.runSync(harness.world.vitals.snapshot)).toEqual(vitalsBefore)
    expect(Effect.runSync(harness.weather.snapshot)).toEqual(weatherBefore)
  })

  it('hands a vehicle delta to the vehicle owner with its decoded occupant', async () => {
    const harness = await makeMultiplayerClientHarness()
    const entity = vehicle(harness.localPlayer)

    harness.deliver({ _tag: 'EntityUpdateDelta', revision: 3, world: OVERWORLD, entity })

    expect(harness.canvasAttributes.get('data-multiplayer-revision')).toBe('3')
    expect(harness.context.state.multiplayerRejection).toBe('')
    expect(harness.calls.applyAuthoritativeVehicle).toEqual([{ entity, occupant: 'local-player' }])
  })

  it('applies a valid authoritative snapshot and a container delta over it', async () => {
    const harness = await makeMultiplayerClientHarness()

    harness.deliver({
      ...authoritativeSnapshot(harness.localPlayer, [{
        furnaceId: JSON.stringify(['overworld', 4, 70, 4]),
        input: { item: 'stone', count: 1 },
        fuel: null,
        output: null,
        burnTicksRemaining: 0,
        cookTicks: 0,
      }]),
      containers: [chest('chest-a', { item: 'stone', count: 2 })],
    })

    expect(harness.canvasAttributes.get('data-multiplayer-revision')).toBe('3')
    expect(harness.context.state.multiplayerRejection).toBe('')
    expect(Effect.runSync(harness.world.vitals.snapshot)).toMatchObject({ healthPoints: 5, hungerPoints: 3, totalExperience: 7 })
    expect(Effect.runSync(harness.weather.snapshot).weather).toBe('thunder')
    expect([...harness.context.state.furnaceStates.keys()]).toEqual([JSON.stringify(['overworld', 4, 70, 4])])

    harness.deliver({ _tag: 'ContainerDelta', revision: 4, world: OVERWORLD, state: chest('chest-b', { item: 'dirt', count: 5 }) })

    expect(harness.canvasAttributes.get('data-multiplayer-revision')).toBe('4')
    expect(harness.context.state.multiplayerRejection).toBe('')
    const containers = Effect.runSync(harness.world.inventory.containerStorageSnapshot).containers
    expect(containers.map(({ id, slots }) => [id, slots[0]?.item, slots[0]?.count])).toEqual([
      ['chest-a', 'stone', 2],
      ['chest-b', 'dirt', 5],
    ])
  })
})

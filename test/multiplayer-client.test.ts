import { Effect, Option, Result, Schema } from 'effect'
import { BrewingServiceStateSchema, CHEST_CONTAINER_CAPACITY, durabilityForItem, furnaceState, INVENTORY_SLOT_COUNT } from '@nerima-games/mc-sim'
import { GAMEPLAY_BREWING_OWNER_ID, snapshotStatusEffects } from '@nerima-games/mx-gameplay'
import {
  CommandId,
  encodeFrame,
  encodeFrameAsVersion,
  EntityId,
  PlayerId,
  PlayerName,
  PROTOCOL_VERSION,
  WorldId,
  type BrewingAction,
  type BrewingStandState,
  type NetworkMessage,
} from '@nerima-games/mx-multiplayer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  BlockAxis,
  blockIdOf,
  blockPosition,
  defaultBlockState,
  encodeBlockState,
  EpochMillis,
  MonotonicTimeSecs,
  WorldRevisionSchema,
} from '@nerima-games/mc-kernel'
import { browserClock, createScreensClock } from '../apps/web/clock'

import {
  BREWING_STALE_RETRY_LIMIT,
  MULTIPLAYER_REPLICATION_OWNERS,
  connectMultiplayer,
  makeMultiplayerChatCommand,
  makeMultiplayerCommandIds,
} from '../apps/web/multiplayer-client'
import type { PersistedFurnaceState } from '../apps/web/session-persistence'
import { createSlotCommandSteps } from '../apps/web/slot-command-steps'
import { makeMultiplayerClientHarness } from './helpers/multiplayer-client-harness'

describe('multiplayer client', () => {
  it('sends crafting cells as item names without stack counts', async () => {
    const harness = await makeMultiplayerClientHarness()
    const multiplayer = Option.getOrThrow(Option.fromNullishOr(harness.context.multiplayer))
    vi.spyOn(harness.context.callbacks, 'getInventoryInteraction').mockReturnValue({
      state: () => ({ grid: { width: 2, height: 2, cells: [{ item: 'oak_planks' }, undefined, undefined, undefined] } }),
      confirmCraftOnce: () => Effect.void,
    })
    const send = vi.spyOn(multiplayer.transport, 'sendCrafting')
    harness.client.requestCrafting()
    expect(send).toHaveBeenCalledOnce()
    expect(send.mock.calls[0]?.[0]).toMatchObject({
      _tag: 'CraftingCommand',
      grid: { width: 2, height: 2, cells: ['oak_planks', null, null, null] },
    })
  })

  it('does not apply later messages from the same batch after the player limit closes the connection', async () => {
    const harness = await makeMultiplayerClientHarness()
    const multiplayer = Option.getOrThrow(Option.fromNullishOr(harness.context.multiplayer))
    for (let i = 0; i < 256; i++) {
      harness.deliver({ _tag: 'PlayerMove', player: PlayerId.make(`remote-${i}`), world: OVERWORLD, at: { x: 1, y: 64, z: 2 }, facing: { yawRadians: 0, pitchRadians: 0 } })
    }
    const overflow = Result.getOrThrow(encodeFrame({ _tag: 'PlayerMove', player: PlayerId.make('overflow'), world: OVERWORLD, at: { x: 1, y: 64, z: 2 }, facing: { yawRadians: 0, pitchRadians: 0 } }))
    const leave = Result.getOrThrow(encodeFrame({ _tag: 'PlayerLeave', player: PlayerId.make('remote-0') }))
    const cell = blockPosition(BlockAxis(1), BlockAxis(64), BlockAxis(2))
    const stone = Option.getOrThrow(blockIdOf('stone'))
    const state = Result.getOrThrow(encodeBlockState(stone, Result.getOrThrow(defaultBlockState(stone))))
    const revision = Schema.decodeUnknownSync(WorldRevisionSchema)(1)
    const worldChange = Result.getOrThrow(encodeFrame({
      _tag: 'ReplicatedWorldSnapshot', world: OVERWORLD, revision, owners: [],
      blocks: [{ dimension: 'overworld', position: cell, reading: { _tag: 'Block', block: stone }, state }],
    }, MULTIPLAYER_REPLICATION_OWNERS))
    const setBlock = vi.spyOn(harness.context.services.currentChunkContext().chunkStore, 'setBlock')
    harness.receiveFrames(overflow, leave, worldChange)
    expect(multiplayer.transport.state()).toBe('closed')
    expect(multiplayer.players.size).toBe(256)
    expect(multiplayer.players.has(PlayerId.make('remote-0'))).toBe(true)
    expect(setBlock).not.toHaveBeenCalled()
    harness.receiveFrames(worldChange)
    harness.client.drainCraftingInbound()
    harness.client.drainAnvilInbound()
    harness.client.drainEnchantingInbound()
    harness.client.drainPlayerDamageInbound()
    expect(setBlock).not.toHaveBeenCalled()
  })

  it.each([64, 65])('limits a displayed chat name of %i characters without changing the player', async (length) => {
    const harness = await makeMultiplayerClientHarness()
    const multiplayer = Option.getOrThrow(Option.fromNullishOr(harness.context.multiplayer))
    const player = PlayerId.make('remote')
    const name = PlayerName.make('n'.repeat(length))
    const row = { textContent: '' }
    const recordChat = vi.spyOn(harness.context.ui, 'recordChat')
    vi.stubGlobal('document', { createElement: () => row })
    try {
      harness.deliver({ _tag: 'PlayerJoin', player, name, at: { x: 1, y: 64, z: 2 } })
      harness.deliver({ _tag: 'Chat', player, text: 'hello' })
      expect(multiplayer.players.get(player)?.name).toBe(name)
      expect(row.textContent).toBe(`<${'n'.repeat(64)}> hello`)
      expect(recordChat).toHaveBeenCalledWith('n'.repeat(64), 'hello')
    } finally {
      vi.unstubAllGlobals()
      vi.restoreAllMocks()
    }
  })

  it.each([256, 257])('handles a snapshot of %i remote players at the limit', async (count) => {
    const harness = await makeMultiplayerClientHarness()
    const multiplayer = Option.getOrThrow(Option.fromNullishOr(harness.context.multiplayer))
    const players = Array.from({ length: count }, (_, i) => ({
      player: PlayerId.make(`remote-${i}`), name: PlayerName.make(`Remote ${i}`), world: OVERWORLD,
      at: { x: 1, y: 64, z: 2 }, facing: { yawRadians: 0, pitchRadians: 0 },
    }))
    harness.deliver({ _tag: 'WorldSnapshot', revision: 1, seed: 1, world: OVERWORLD, blocks: [], levers: [], poweredRails: [], players })
    expect(multiplayer.transport.state()).toBe(count === 256 ? 'open' : 'closed')
    expect(multiplayer.players.size).toBe(count === 256 ? 256 : 0)
  })

  it.each(['PlayerJoin', 'PlayerMove'] as const)('closes on a 257th remote player arriving by %s', async (tag) => {
    const harness = await makeMultiplayerClientHarness()
    const multiplayer = Option.getOrThrow(Option.fromNullishOr(harness.context.multiplayer))
    for (let i = 0; i < 256; i++) {
      harness.deliver({
        _tag: 'PlayerMove', player: PlayerId.make(`remote-${i}`), world: OVERWORLD,
        at: { x: 1, y: 64, z: 2 }, facing: { yawRadians: 0, pitchRadians: 0 },
      })
    }
    expect(multiplayer.players.size).toBe(256)
    expect(multiplayer.transport.state()).toBe('open')
    if (tag === 'PlayerMove') {
      harness.deliver({ _tag: 'PlayerMove', player: PlayerId.make('overflow'), world: OVERWORLD, at: { x: 1, y: 64, z: 2 }, facing: { yawRadians: 0, pitchRadians: 0 } })
    } else {
      harness.deliver({ _tag: 'PlayerJoin', player: PlayerId.make('overflow'), name: PlayerName.make('Overflow'), at: { x: 1, y: 64, z: 2 } })
    }
    expect(multiplayer.transport.state()).toBe('closed')
    expect(multiplayer.players.size).toBe(256)
  })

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
  it('keeps singleplayer connection setup inert', async () => {
    const storageEvents: Array<string> = []
    const bootErrors: Array<string> = []
    const result = await Effect.runPromise(connectMultiplayer({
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
    }))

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
  it('keeps remote health from snapshots and deltas across movement and rejoin', async () => {
    const harness = await makeMultiplayerClientHarness()
    const remote = PlayerId.make('bob')
    const move = { _tag: 'PlayerMove' as const, player: remote, world: OVERWORLD, at: { x: 1, y: 64, z: 2 }, facing: { yawRadians: 0, pitchRadians: 0 } }
    harness.deliver(move)
    const players = runtimeOf(harness).players
    harness.deliver({ ...authoritativeSnapshot(harness.localPlayer, []), vitals: [{ player: remote, state: { health: 0, hunger: 20, experience: 0 } }] })
    expect(players.get(remote)?.health).toBe(0)
    harness.deliver(move)
    expect(players.get(remote)?.health).toBe(0)
    harness.deliver({ _tag: 'PlayerVitalsDelta', revision: 4, world: OVERWORLD, player: remote, state: { health: 20, hunger: 20, experience: 0 } })
    harness.deliver({ _tag: 'PlayerVitalsDelta', revision: 3, world: OVERWORLD, player: remote, state: { health: 0, hunger: 20, experience: 0 } })
    expect(players.get(remote)?.health).toBe(20)
    harness.deliver({ _tag: 'PlayerLeave', player: remote })
    harness.deliver(move)
    expect(players.get(remote)?.health).toBeUndefined()
    harness.deliver({ _tag: 'PlayerVitalsDelta', revision: 5, world: OVERWORLD, player: remote, state: { health: 0, hunger: 20, experience: 0 } })
    expect(players.get(remote)?.health).toBe(0)
    harness.deliver(move)
    expect(players.get(remote)?.health).toBe(0)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('applies queued enchantments after an unrelated newer delta', async () => {
    const harness = await makeMultiplayerClientHarness()
    const player = harness.localPlayer
    harness.deliver({ _tag: 'PlayerInventoryDelta', revision: 1, world: OVERWORLD, player, state: inventoryWith({ item: 'diamond_sword', count: 1 }) })
    harness.receiveFrames(JSON.stringify({
      _tag: 'PlayerEnchantmentsDelta', revision: 2, world: OVERWORLD, player, seed: 9,
      items: [{ slot: 0, item: { item: 'diamond_sword', durability: durabilityForItem('diamond_sword'), enchantments: [{ id: 'sharpness', level: 3 }] } }],
    }))
    harness.deliver({ _tag: 'PlayerVitalsDelta', revision: 3, world: OVERWORLD, player, state: { health: 20, hunger: 20, experience: 0 } })
    harness.client.drainEnchantingInbound()
    expect(Effect.runSync(harness.world.inventory.storageSnapshot).inventory.slots[0]).toMatchObject({
      item: 'diamond_sword', components: { enchantments: { 'minecraft:sharpness': 3 } },
    })
    expect(harness.context.state.enchantmentSeed).toBe(9)
  })

  it.each(['before', 'after'] as const)('stores book enchantments when metadata arrives %s inventory', async (order) => {
    const harness = await makeMultiplayerClientHarness()
    const player = harness.localPlayer
    harness.deliver({ _tag: 'PlayerInventoryDelta', revision: 1, world: OVERWORLD, player, state: inventoryWith({ item: 'book', count: 1 }) })
    const inventory = () => harness.deliver({ _tag: 'PlayerInventoryDelta', revision: 2, world: OVERWORLD, player, state: inventoryWith({ item: 'enchanted_book', count: 1 }) })
    const metadata = () => {
      harness.receiveFrames(JSON.stringify({
        _tag: 'PlayerEnchantmentsDelta', revision: 2, world: OVERWORLD, player, seed: 9,
        items: [{ slot: 0, item: { item: 'enchanted_book', durability: null, enchantments: [{ id: 'sharpness', level: 3 }] } }],
      }))
      harness.client.drainEnchantingInbound()
    }
    if (order === 'before') { metadata(); inventory() } else { inventory(); metadata() }
    const book = Effect.runSync(harness.world.inventory.storageSnapshot).inventory.slots[0]
    expect(book).toMatchObject({ item: 'enchanted_book', count: 1, components: { storedEnchantments: { 'minecraft:sharpness': 3 } } })
    expect(book?.components.enchantments).toBeUndefined()
  })

  it('displays the inventory-full enchanting rejection', async () => {
    const harness = await makeMultiplayerClientHarness()
    harness.context.state.multiplayerHandshakeComplete = true
    expect(harness.client.requestEnchanting(0)).toBe(true)
    harness.receiveFrames(JSON.stringify({
      _tag: 'EnchantingCommandResult', commandId: CommandId.make(harness.client.requestIdFor('enchanting', 1)),
      revision: 1, accepted: false, reason: 'inventory-full',
    }))
    harness.client.drainEnchantingInbound()
    expect(harness.context.state.enchantingStatus).toBe('Cannot enchant: inventory-full')
    expect(harness.calls.playedCues).toEqual([])
  })

  it('does not send an enchanting command when the table cannot be read', async () => {
    const harness = await makeMultiplayerClientHarness()
    harness.context.state.multiplayerHandshakeComplete = true
    vi.spyOn(harness.context.services, 'getEnchantingTable').mockReturnValue(undefined)
    const send = vi.spyOn(runtimeOf(harness).transport, 'sendEnchanting')
    expect(harness.client.requestEnchanting(0)).toBe(false)
    expect(send).not.toHaveBeenCalled()
  })

  it('applies queued names after an unrelated newer delta', async () => {
    const harness = await makeMultiplayerClientHarness()
    const player = harness.localPlayer
    harness.receiveFrames(JSON.stringify({ _tag: 'PlayerAnvilNamesDelta', revision: 2, world: OVERWORLD, player, names: [{ slot: 0, name: 'Named' }] }))
    harness.deliver({ _tag: 'PlayerVitalsDelta', revision: 3, world: OVERWORLD, player, state: { health: 20, hunger: 20, experience: 0 } })
    harness.client.drainAnvilInbound()
    expect(harness.context.state.customNames.get('0')).toBe('Named')
  })

  it('keeps each metadata revision ordered within a world and accepts a lower revision in another world', async () => {
    const harness = await makeMultiplayerClientHarness()
    const player = harness.localPlayer
    const sendMetadata = (world: WorldId, revision: number, name: string, seed: number) => {
      harness.receiveFrames(
        JSON.stringify({ _tag: 'PlayerAnvilNamesDelta', revision, world, player, names: [{ slot: 0, name }] }),
        JSON.stringify({ _tag: 'PlayerEnchantmentsDelta', revision, world, player, seed, items: [] }),
      )
      harness.client.drainAnvilInbound()
      harness.client.drainEnchantingInbound()
    }
    sendMetadata(OVERWORLD, 4, 'Newest', 4)
    sendMetadata(OVERWORLD, 3, 'Older', 3)
    expect(harness.context.state.customNames.get('0')).toBe('Newest')
    expect(harness.context.state.enchantmentSeed).toBe(4)

    Effect.runSync(harness.world.player.setDimension('nether'))
    sendMetadata(NETHER, 2, 'Nether', 2)
    expect(harness.context.state.customNames.get('0')).toBe('Nether')
    expect(harness.context.state.enchantmentSeed).toBe(2)
  })

  it('keeps the command revision after applying older queued metadata', async () => {
    const harness = await makeMultiplayerClientHarness()
    const player = harness.localPlayer
    const sendAnvil = vi.spyOn(runtimeOf(harness).transport, 'sendAnvil')
    const sendEnchanting = vi.spyOn(runtimeOf(harness).transport, 'sendEnchanting')
    harness.receiveFrames(
      JSON.stringify({ _tag: 'PlayerAnvilNamesDelta', revision: 2, world: OVERWORLD, player, names: [{ slot: 0, name: 'Named' }] }),
      JSON.stringify({ _tag: 'PlayerEnchantmentsDelta', revision: 2, world: OVERWORLD, player, seed: 9, items: [] }),
    )
    harness.deliver({ _tag: 'PlayerVitalsDelta', revision: 3, world: OVERWORLD, player, state: { health: 20, hunger: 20, experience: 0 } })
    harness.client.drainAnvilInbound()
    harness.client.drainEnchantingInbound()
    expect(harness.context.state.customNames.get('0')).toBe('Named')
    expect(harness.context.state.enchantmentSeed).toBe(9)
    expect(harness.client.requestAnvil()).toBe(true)
    expect(harness.client.requestEnchanting(0)).toBe(true)
    expect(sendAnvil).toHaveBeenCalledWith(expect.objectContaining({ expectedRevision: 3 }))
    expect(sendEnchanting).toHaveBeenCalledWith(expect.objectContaining({ expectedRevision: 3, at: { x: 0, y: 64, z: 0 }, bookshelfCount: 15 }))
  })

  it('does not advance the enchantment revision when the storage update fails', async () => {
    const harness = await makeMultiplayerClientHarness()
    const failure = Schema.decodeUnknownResult(Schema.String)(42)
    if (Result.isSuccess(failure)) throw new Error('expected invalid string')
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.spyOn(harness.context.services, 'updatePlayerStorage').mockReturnValueOnce(Result.fail(failure.failure))
    const send = (revision: number, seed: number) => {
      harness.receiveFrames(JSON.stringify({
        _tag: 'PlayerEnchantmentsDelta', revision, world: OVERWORLD, player: harness.localPlayer, seed, items: [],
      }))
      harness.client.drainEnchantingInbound()
    }
    send(4, 4)
    expect(harness.context.state.enchantmentSeed).toBe(0)
    send(3, 3)
    expect(harness.context.state.enchantmentSeed).toBe(3)
  })

  it.each([
    ['before', ['enchantments', 'inventory']],
    ['after', ['inventory', 'enchantments']],
  ] as const)('keeps server enchantments on their stack when they arrive %s the inventory', async (_name, order) => {
    const harness = await makeMultiplayerClientHarness()
    const player = harness.localPlayer
    const sword = { item: 'diamond_sword', count: 1 }
    harness.deliver({ _tag: 'PlayerInventoryDelta', revision: 1, world: OVERWORLD, player, state: inventoryWith(sword) })
    const messages = {
      inventory: (revision: number): NetworkMessage =>
        ({ _tag: 'PlayerInventoryDelta', revision, world: OVERWORLD, player, state: inventoryWith(sword) }),
      enchantments: (revision: number): NetworkMessage => ({
        _tag: 'PlayerEnchantmentsDelta',
        revision,
        world: OVERWORLD,
        player,
        seed: 9,
        items: [{ slot: 0, item: { item: 'diamond_sword', durability: durabilityForItem('diamond_sword'), enchantments: [{ id: 'sharpness', level: 3 }] } }],
      }),
    }

    order.forEach((kind, index) => {
      const message = messages[kind](index + 2)
      // The server sends enchantments as bare JSON, outside the replication frame.
      if (kind === 'enchantments') harness.receiveFrames(JSON.stringify(message))
      else harness.deliver(message)
      harness.client.drainEnchantingInbound()
    })

    const slotZero = () => Effect.runSync(harness.world.inventory.storageSnapshot).inventory.slots[0]
    expect(slotZero()).toMatchObject({ item: 'diamond_sword', components: { enchantments: { 'minecraft:sharpness': 3 } } })
    expect(harness.context.state.enchantmentSeed).toBe(9)

    harness.deliver({
      _tag: 'PlayerInventoryDelta', revision: 4, world: OVERWORLD, player, state: inventoryWith({ item: 'stone', count: 3 }),
    })
    expect(slotZero()).toMatchObject({ item: 'stone', count: 3 })
    expect(slotZero()?.components.enchantments).toBeUndefined()
  })

  it('plays the spatial enchant cue only after the server accepts an enchanting command', async () => {
    const harness = await makeMultiplayerClientHarness()
    harness.context.state.multiplayerHandshakeComplete = true
    expect(harness.client.requestEnchanting(0)).toBe(true)
    const playerPosition = Effect.runSync(harness.world.player.pose).feetPosition

    harness.receiveFrames(JSON.stringify({
      _tag: 'EnchantingCommandResult',
      commandId: CommandId.make(harness.client.requestIdFor('enchanting', 1)),
      revision: 1,
      accepted: true,
    }))
    harness.client.drainEnchantingInbound()

    expect(harness.calls.playedCues).toEqual([{ cueId: 'enchant', position: playerPosition }])
  })

  it('does not play the enchant cue when the server rejects an enchanting command', async () => {
    const harness = await makeMultiplayerClientHarness()
    harness.context.state.multiplayerHandshakeComplete = true
    expect(harness.client.requestEnchanting(0)).toBe(true)

    harness.receiveFrames(JSON.stringify({
      _tag: 'EnchantingCommandResult',
      commandId: CommandId.make(harness.client.requestIdFor('enchanting', 1)),
      revision: 1,
      accepted: false,
      reason: 'insufficient-lapis',
    }))
    harness.client.drainEnchantingInbound()

    expect(harness.context.state.enchantingStatus).toBe('Cannot enchant: insufficient-lapis')
    expect(harness.calls.playedCues).toEqual([])
  })

  it('reports server vitals only after a message that carries them', async () => {
    const harness = await makeMultiplayerClientHarness()
    expect(harness.client.serverVitalsApplied()).toBe(false)
    harness.deliver({ ...authoritativeSnapshot(harness.localPlayer, []), revision: 1, vitals: [] })
    expect(harness.canvasAttributes.get('data-multiplayer-revision')).toBe('1')
    expect(harness.client.serverVitalsApplied()).toBe(false)
    harness.deliver({ ...authoritativeSnapshot(harness.localPlayer, []), revision: 2 })
    expect(harness.client.serverVitalsApplied()).toBe(true)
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

  it('reports an inventory command once its delta is applied, or once it is rejected for good', async () => {
    const harness = await makeMultiplayerClientHarness()
    const reject = (command: number, revision: number, resyncRequired: boolean): void => harness.deliver({
      _tag: 'AuthoritativeCommandRejected',
      commandId: harness.commandIds.commandIdFor('inventory', command),
      revision,
      world: OVERWORLD,
      reason: 'invalid-command',
      resyncRequired,
    })
    harness.client.sendInventoryCommand({ _tag: 'swap-items', source: 0, destination: 1 })
    harness.deliver({
      _tag: 'AuthoritativeCommandAccepted', commandId: harness.commandIds.commandIdFor('inventory', 1), revision: 4, world: OVERWORLD,
    })
    expect(harness.calls.slotCommandSettled).toEqual([])
    harness.deliver({
      _tag: 'PlayerInventoryDelta', revision: 4, world: OVERWORLD, player: harness.localPlayer, state: inventoryWith({ item: 'stone', count: 3 }),
    })
    expect(harness.calls.slotCommandSettled).toEqual([['inventory', true]])

    harness.client.sendInventoryCommand({ _tag: 'swap-items', source: 0, destination: 1 })
    reject(2, 5, false)
    expect(harness.calls.slotCommandSettled).toEqual([['inventory', true], ['inventory', false]])

    harness.client.sendInventoryCommand({ _tag: 'swap-items', source: 0, destination: 1 })
    reject(3, 6, true)
    expect(harness.calls.slotCommandSettled).toHaveLength(2)
  })

  it('takes no other inventory command until a stale one is sent again and settled', async () => {
    const harness = await makeMultiplayerClientHarness()
    const settle = (command: number, revision: number): void => {
      harness.deliver({
        _tag: 'AuthoritativeCommandAccepted', commandId: harness.commandIds.commandIdFor('inventory', command), revision, world: OVERWORLD,
      })
      harness.deliver({
        _tag: 'PlayerInventoryDelta', revision, world: OVERWORLD, player: harness.localPlayer, state: inventoryWith({ item: 'stone', count: 3 }),
      })
    }
    harness.client.sendInventoryCommand({ _tag: 'swap-items', source: 0, destination: 1 })
    harness.deliver({
      _tag: 'AuthoritativeCommandRejected',
      commandId: harness.commandIds.commandIdFor('inventory', 1),
      revision: 2,
      world: OVERWORLD,
      reason: 'stale-revision',
      resyncRequired: true,
    })
    expect(harness.client.sendInventoryCommand({ _tag: 'swap-items', source: 4, destination: 5 })).toBe(false)
    expect(harness.client.sendInventorySelection(2)).toBe(true)

    harness.deliver(authoritativeSnapshot(harness.localPlayer, []))
    expect(harness.calls.slotCommandSettled).toEqual([])
    settle(2, 4)
    expect(harness.calls.slotCommandSettled).toEqual([['inventory', true]])
    settle(3, 5)
    expect(harness.client.sendInventoryCommand({ _tag: 'swap-items', source: 4, destination: 5 })).toBe(true)
  })

  it('closes a chest only after the last command of a gesture', async () => {
    const harness = await makeMultiplayerClientHarness()
    const move = {
      _tag: 'ContainerCommand' as const,
      containerId: 'chest-1',
      action: {
        _tag: 'move-item' as const,
        source: { _tag: 'player-slot' as const, slot: 0 },
        destination: { _tag: 'container-slot' as const, slot: 0 },
        count: 1,
      },
    }
    const reject = (command: number): void => harness.deliver({
      _tag: 'AuthoritativeCommandRejected',
      commandId: harness.commandIds.commandIdFor('facility', command),
      revision: command,
      world: OVERWORLD,
      reason: 'invalid-command',
      resyncRequired: false,
    })
    harness.onSlotCommandSettled(() => { harness.client.sendFacilityCommand(move) })
    harness.client.sendFacilityCommand(move)
    harness.context.state.closeChestOnFacilityIdle = true

    reject(1)
    expect(harness.calls.setInventoryOpen).toEqual([])
    harness.onSlotCommandSettled(() => undefined)
    reject(2)
    expect(harness.calls.setInventoryOpen).toEqual([false])
    expect(harness.calls.slotCommandSettled).toEqual([['facility', false], ['facility', false]])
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
        station: 'furnace',
        burnTicksRemaining: 0,
        burnTicksTotal: 0,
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
        station: 'furnace',
        burnTicksRemaining: 0,
        burnTicksTotal: 0,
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
        station: 'furnace',
        burnTicksRemaining: 0,
        burnTicksTotal: 0,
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

  describe('shields from a server whose mc-kernel still stacks them', () => {
    const NEW = { current: 336, max: 336 }
    const WORN = { current: 300, max: 336 }
    const NO_DURABILITY = Array.from({ length: INVENTORY_SLOT_COUNT }, () => null)

    it.each([
      ['one without durability', { item: 'shield', count: 1 }, NEW],
      ['a full stack', { item: 'shield', count: 64 }, NEW],
      ['one with durability', { item: 'shield', count: 1, durability: WORN }, WORN],
    ])('shows %s as a single shield', async (_name, stack, durability) => {
      const harness = await makeMultiplayerClientHarness()

      harness.deliver({
        ...authoritativeSnapshot(harness.localPlayer, []),
        inventories: [{ player: harness.localPlayer, state: { ...inventoryWith(stack), durability: NO_DURABILITY } }],
        containers: [chest('chest-a', stack)],
      })

      expect(harness.context.state.multiplayerRejection).toBe('')
      const storage = Effect.runSync(harness.world.inventory.storageSnapshot)
      expect(storage.inventory.slots[0]).toMatchObject({ item: 'shield', count: 1 })
      expect(storage.inventoryDurability[0]).toEqual(durability)
      const containers = Effect.runSync(harness.world.inventory.containerStorageSnapshot).containers
      expect(containers[0]?.slots[0]).toMatchObject({ item: 'shield', count: 1, durability })
    })

    it('shows a stack left in a furnace as a single shield', async () => {
      const harness = await makeMultiplayerClientHarness()
      const furnaceId = JSON.stringify(['overworld', 1, 64, 2])

      harness.deliver({
        _tag: 'FurnaceDelta',
        revision: 1,
        world: OVERWORLD,
        state: {
          furnaceId,
          station: 'furnace',
          input: { item: 'shield', count: 2 },
          fuel: null,
          output: null,
          burnTicksRemaining: 0,
          burnTicksTotal: 0,
          cookTicks: 0,
        },
      })

      expect(harness.context.state.multiplayerRejection).toBe('')
      expect(harness.context.state.furnaceStates.get(furnaceId)?.state.input).toMatchObject({ item: 'shield', count: 1 })
    })

    it('still refuses a stack the older kernel could not hold', async () => {
      const harness = await makeMultiplayerClientHarness()

      harness.deliver({ _tag: 'ContainerDelta', revision: 1, world: OVERWORLD, state: chest('chest-a', { item: 'shield', count: 65 }) })

      expect(harness.context.state.multiplayerRejection).toBe('invalid container')
    })
  })
})

const OPEN_STAND = { x: 3, y: 64, z: 5 }
const OTHER_STAND = { x: -2, y: 70, z: 9 }

const brewingStand = (overrides: Partial<BrewingStandState> = {}): BrewingStandState => ({
  bottles: [{ item: 'water_bottle', count: 1 }, null, { item: 'water_bottle', count: 1 }],
  ingredient: { item: 'nether_wart', count: 1 },
  fuel: { item: 'blaze_powder', count: 2 },
  fuelCharges: 17,
  brewProgressSecs: 4.5,
  ...overrides,
})

const brewingStandDelta = (
  revision: number,
  at: { readonly x: number; readonly y: number; readonly z: number },
  state: BrewingStandState,
): NetworkMessage => ({ _tag: 'BrewingStandDelta', revision, world: OVERWORLD, at, state })

const encodedFrame = (message: NetworkMessage): string => {
  const frame = encodeFrame(message)
  if (Result.isFailure(frame)) throw new Error(`the test message does not encode: ${String(frame.failure)}`)
  return frame.success
}

/** A valid frame with its message edited after encoding, so the codec sees what the server could send. */
const editedFrame = (message: NetworkMessage, edit: (message: Record<string, unknown>) => void): string => {
  const envelope: { message: Record<string, unknown> } = JSON.parse(encodedFrame(message))
  edit(envelope.message)
  return JSON.stringify(envelope)
}

type Harness = Awaited<ReturnType<typeof makeMultiplayerClientHarness>>

const runtimeOf = (harness: Harness): NonNullable<Harness['context']['multiplayer']> => {
  const multiplayer = harness.context.multiplayer
  if (multiplayer === undefined) throw new Error('the harness has no multiplayer runtime')
  return multiplayer
}

describe('multiplayer brewing over protocol 12', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  const openStand = (harness: Harness, at = OPEN_STAND): void => {
    harness.context.state.brewingOpen.set(true)
    harness.context.state.activeBrewingStandAt = at
  }

  const brewingOwner = (harness: Harness) =>
    Effect.runSync(harness.context.services.gameplayCommit.coordinator.snapshot(GAMEPLAY_BREWING_OWNER_ID, BrewingServiceStateSchema))

  const slotNames = (state: ReturnType<typeof brewingOwner>['state']) => ({
    bottles: state.bottles.map((slot) => slot === undefined ? null : [slot.item, slot.count]),
    ingredient: state.ingredient === undefined ? null : [state.ingredient.item, state.ingredient.count],
    fuel: state.fuel === undefined ? null : [state.fuel.item, state.fuel.count],
    fuelCharges: state.fuelCharges,
    brewProgressSecs: state.brewProgressSecs,
  })

  it('restores all three bottles, the ingredient, the fuel and the progress of the open stand', async () => {
    const harness = await makeMultiplayerClientHarness()
    const renderBrewingUi = vi.spyOn(harness.context.callbacks, 'renderBrewingUi')
    openStand(harness)

    harness.deliver(brewingStandDelta(2, OPEN_STAND, brewingStand()))

    expect(slotNames(brewingOwner(harness).state)).toEqual({
      bottles: [['water_bottle', 1], null, ['water_bottle', 1]],
      ingredient: ['nether_wart', 1],
      fuel: ['blaze_powder', 2],
      fuelCharges: 17,
      brewProgressSecs: 4.5,
    })
    expect(harness.canvasAttributes.get('data-multiplayer-revision')).toBe('2')
    expect(harness.context.state.multiplayerRejection).toBe('')
    expect(renderBrewingUi).toHaveBeenCalledOnce()
  })

  it('keeps a delta for a stand that is not open and shows it when that stand opens', async () => {
    const harness = await makeMultiplayerClientHarness()
    const enqueueOutbound = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
    openStand(harness)
    harness.deliver(brewingStandDelta(1, OPEN_STAND, brewingStand()))
    const openOwner = brewingOwner(harness)

    harness.deliver(brewingStandDelta(2, OTHER_STAND, brewingStand({
      bottles: [null, { item: 'awkward_potion', count: 1 }, null],
      ingredient: null,
      brewProgressSecs: 0,
    })))

    expect(brewingOwner(harness)).toEqual(openOwner)
    expect(harness.canvasAttributes.get('data-multiplayer-revision')).toBe('2')

    openStand(harness, OTHER_STAND)
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'open' }))).toBe(true)

    expect(slotNames(brewingOwner(harness).state)).toMatchObject({
      bottles: [null, ['awkward_potion', 1], null],
      ingredient: null,
      brewProgressSecs: 0,
    })
    expect(enqueueOutbound).toHaveBeenCalledExactlyOnceWith({
      _tag: 'BrewingCommand',
      action: { _tag: 'open' },
      at: OTHER_STAND,
      commandId: harness.commandIds.commandIdFor('brewing', 1),
      expectedRevision: 2,
      player: harness.localPlayer,
      world: OVERWORLD,
    })
    const sent = enqueueOutbound.mock.calls[0]?.[0]
    expect(sent === undefined ? undefined : Result.isSuccess(encodeFrame(sent))).toBe(true)
  })

  it('refuses a stand state that mc-sim rejects and keeps the owner and the revision', async () => {
    const harness = await makeMultiplayerClientHarness()
    openStand(harness)
    harness.deliver(brewingStandDelta(1, OPEN_STAND, brewingStand()))
    const before = brewingOwner(harness)

    harness.deliver(brewingStandDelta(2, OPEN_STAND, brewingStand({
      bottles: [{ item: UNKNOWN_ITEM, count: 1 }, null, null],
    })))

    expect(brewingOwner(harness)).toEqual(before)
    expect(harness.canvasAttributes.get('data-multiplayer-revision')).toBe('1')
    expect(harness.context.state.multiplayerRejection).toBe('invalid brewing stand')
    expect(harness.multiplayerStatus.textContent).toBe('Invalid brewing stand from the multiplayer server was not applied.')
  })

  it.each([
    ['two bottles', (message: Record<string, unknown>) => {
      message['state'] = { ...brewingStand(), bottles: [null, null] }
    }],
    ['four bottles', (message: Record<string, unknown>) => {
      message['state'] = { ...brewingStand(), bottles: [null, null, null, null] }
    }],
    ['the protocol 11 single-bottle state', (message: Record<string, unknown>) => {
      message['state'] = { fuelUnits: 2, bottle: 'water_bottle', brewing: { output: 'awkward', remainingSecs: 10 } }
    }],
  ])('drops a brewing stand delta carrying %s at the codec', async (_what, edit) => {
    const harness = await makeMultiplayerClientHarness()
    openStand(harness)
    const before = brewingOwner(harness)
    const countersBefore = Effect.runSync(runtimeOf(harness).host.countersSnapshot)

    harness.receiveFrames(editedFrame(brewingStandDelta(1, OPEN_STAND, brewingStand()), edit))

    expect(brewingOwner(harness)).toEqual(before)
    expect(harness.canvasAttributes.get('data-multiplayer-revision')).toBe('0')
    expect(Effect.runSync(runtimeOf(harness).host.countersSnapshot).malformed).toBe(countersBefore.malformed + 1)
  })

  it('drops brewing frames whose protocol version is not exactly the current one', async () => {
    const harness = await makeMultiplayerClientHarness()
    openStand(harness)
    const before = brewingOwner(harness)
    const countersBefore = Effect.runSync(runtimeOf(harness).host.countersSnapshot)

    for (const version of [PROTOCOL_VERSION - 1, PROTOCOL_VERSION + 1]) {
      const frame = encodeFrameAsVersion(version, brewingStandDelta(1, OPEN_STAND, brewingStand()))
      if (Result.isFailure(frame)) throw new Error(`protocol ${String(version)} does not encode the delta`)
      harness.receiveFrames(frame.success)
    }

    expect(brewingOwner(harness)).toEqual(before)
    expect(harness.canvasAttributes.get('data-multiplayer-revision')).toBe('0')
    expect(Effect.runSync(runtimeOf(harness).host.countersSnapshot).versionMismatched)
      .toBe(countersBefore.versionMismatched + 2)
  })

  it('tells the player when the server speaks another protocol version', async () => {
    const harness = await makeMultiplayerClientHarness()
    const reported = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const mismatched = (revision: number): string => {
      const frame = encodeFrameAsVersion(PROTOCOL_VERSION - 1, brewingStandDelta(revision, OPEN_STAND, brewingStand()))
      if (Result.isFailure(frame)) throw new Error('the previous protocol version does not encode the delta')
      return frame.success
    }

    harness.deliver(brewingStandDelta(1, OPEN_STAND, brewingStand()))
    expect(harness.multiplayerStatus.textContent).toBe('Connecting to multiplayer server...')
    expect(reported).not.toHaveBeenCalled()

    harness.receiveFrames(mismatched(2))
    const mismatchStatus = 'The multiplayer server and this client use different protocol versions; server updates are not applied.'
    expect(harness.multiplayerStatus).toEqual({ hidden: false, textContent: mismatchStatus })
    expect(harness.context.state.multiplayerRejection).toBe('protocol version mismatch')
    expect(harness.canvasAttributes.get('data-multiplayer-rejection')).toBe('protocol version mismatch')
    expect(reported.mock.calls[0]?.[1]).toMatchObject({ _tag: 'ServerProtocolVersionMismatch', droppedFrames: 1 })

    // A later status line, such as the handshake's, gives way to the next dropped frame.
    harness.context.ui.multiplayerStatus.textContent = 'Connected as Local'
    harness.receiveFrames(mismatched(3))
    expect(harness.multiplayerStatus.textContent).toBe(mismatchStatus)
  })

  const statusEffects = (harness: Harness) =>
    Effect.runSync(snapshotStatusEffects(harness.context.services.gameplayState, harness.context.services.gameplayCommit))

  const poisonDelta = (player: PlayerId, revision: number): NetworkMessage => ({
    _tag: 'PlayerStatusEffectsDelta',
    revision,
    world: OVERWORLD,
    player,
    state: { effects: [{ type: 'poison', amplifier: 0, remainingSecs: 30, pulseClockSecs: 0 }] },
  })

  it('applies visible status effects to the local player only', async () => {
    const harness = await makeMultiplayerClientHarness()

    harness.deliver(poisonDelta(PlayerId.make('remote-player'), 1))
    expect(statusEffects(harness).effects).toEqual([])
    expect(harness.canvasAttributes.get('data-multiplayer-revision')).toBe('1')

    harness.deliver(poisonDelta(harness.localPlayer, 2))
    expect(statusEffects(harness).effects).toMatchObject([{ type: 'poison', amplifier: 0, remainingSecs: 30 }])
    expect(harness.canvasAttributes.get('data-multiplayer-revision')).toBe('2')
  })

  it('restores protection effects and absorption health from the server', async () => {
    const harness = await makeMultiplayerClientHarness()
    const effects = ['absorption', 'resistance', 'fire_resistance'] as const
    harness.deliver({
      _tag: 'PlayerStatusEffectsDelta', revision: 1, world: OVERWORLD, player: harness.localPlayer,
      state: { absorptionHealthPoints: 4, effects: effects.map((type) => ({ type, amplifier: 0, remainingSecs: 30, pulseClockSecs: 0 })) },
    })
    expect(statusEffects(harness)).toMatchObject({
      absorptionHealthPoints: 4,
      effects: effects.map((type) => ({ type, amplifier: 0, remainingSecs: 30 })),
    })
  })

  it('drops a status-effect delta naming an effect outside the visible set at the codec', async () => {
    const harness = await makeMultiplayerClientHarness()
    const countersBefore = Effect.runSync(runtimeOf(harness).host.countersSnapshot)

    harness.receiveFrames(editedFrame(poisonDelta(harness.localPlayer, 1), (message) => {
      message['state'] = { effects: [{ type: 'night_vision', amplifier: 0, remainingSecs: 30, pulseClockSecs: 0 }] }
    }))

    expect(statusEffects(harness).effects).toEqual([])
    expect(harness.canvasAttributes.get('data-multiplayer-revision')).toBe('0')
    expect(Effect.runSync(runtimeOf(harness).host.countersSnapshot).malformed).toBe(countersBefore.malformed + 1)
  })

  it('refuses a status effect without the amplifier the owner requires', async () => {
    const harness = await makeMultiplayerClientHarness()

    harness.deliver({
      _tag: 'PlayerStatusEffectsDelta',
      revision: 1,
      world: OVERWORLD,
      player: harness.localPlayer,
      state: { effects: [{ type: 'speed', remainingSecs: 30, pulseClockSecs: 0 }] },
    })

    expect(statusEffects(harness).effects).toEqual([])
    expect(harness.canvasAttributes.get('data-multiplayer-revision')).toBe('0')
    expect(harness.context.state.multiplayerRejection).toBe('invalid status effects')
  })

  it.each([
    { action: { _tag: 'insert-bottle', slot: 4, bottleIndex: 0 } as const, expected: { _tag: 'BrewingCommand', action: { _tag: 'insert-bottle', slot: 4, bottleIndex: 0 }, at: OPEN_STAND } },
    { action: { _tag: 'collect', bottleIndex: 0 } as const, expected: { _tag: 'BrewingCommand', action: { _tag: 'collect', bottleIndex: 0 }, at: OPEN_STAND } },
    { action: { _tag: 'drink', slot: 4 } as const, expected: { _tag: 'DrinkPotionCommand', slot: 4 } },
  ])('sends $action._tag once after the pending open succeeds', async ({ action, expected }) => {
    const harness = await makeMultiplayerClientHarness()
    const sent = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
    openStand(harness)
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'open' }))).toBe(true)
    Effect.runSync(harness.client.requestBrewing(action))
    expect(sent).toHaveBeenCalledTimes(1)
    harness.deliver({ _tag: 'BrewingCommandAccepted', commandId: harness.commandIds.commandIdFor('brewing', 1), revision: 1 })
    expect(sent).toHaveBeenCalledTimes(2)
    expect(sent).toHaveBeenLastCalledWith(expect.objectContaining({ ...expected, expectedRevision: 1 }))
  })

  it('resolves the first collect selection against the open response and rejects a later operation', async () => {
    const harness = await makeMultiplayerClientHarness()
    const sent = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
    openStand(harness)
    expect(Effect.runSync(harness.client.isBrewingOpenPending())).toBe(false)
    Effect.runSync(harness.client.requestBrewing({ _tag: 'open' }))
    expect(Effect.runSync(harness.client.isBrewingOpenPending())).toBe(true)
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'collect-selection', bottleIndex: undefined }))).toBe(true)
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'collect', bottleIndex: 0 }))).toBe(false)
    expect(sent).toHaveBeenCalledTimes(1)
    harness.deliver(brewingStandDelta(1, OPEN_STAND, brewingStand({ bottles: [null, { item: 'water_bottle', count: 1 }, null], brewProgressSecs: 0 })))
    harness.deliver({ _tag: 'BrewingCommandAccepted', commandId: harness.commandIds.commandIdFor('brewing', 1), revision: 1 })
    expect(Effect.runSync(harness.client.isBrewingOpenPending())).toBe(false)
    expect(sent).toHaveBeenCalledTimes(2)
    expect(sent).toHaveBeenLastCalledWith(expect.objectContaining({ action: { _tag: 'collect', bottleIndex: 1 }, expectedRevision: 1 }))
  })

  it.each([
    { bottles: [null, null, null] as BrewingStandState['bottles'], brewProgressSecs: 0, status: 'Cannot collect bottle: Empty' },
    { bottles: [{ item: 'water_bottle', count: 1 }, null, null] as BrewingStandState['bottles'], brewProgressSecs: 1, status: 'Cannot collect bottle: Brewing' },
  ])('does not send a held collect if the authoritative state is invalid', async ({ bottles, brewProgressSecs, status }) => {
    const harness = await makeMultiplayerClientHarness()
    const sent = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
    openStand(harness)
    Effect.runSync(harness.client.requestBrewing({ _tag: 'open' }))
    Effect.runSync(harness.client.requestBrewing({ _tag: 'collect-selection', bottleIndex: undefined }))
    harness.deliver(brewingStandDelta(1, OPEN_STAND, brewingStand({ bottles, brewProgressSecs })))
    harness.deliver({ _tag: 'BrewingCommandAccepted', commandId: harness.commandIds.commandIdFor('brewing', 1), revision: 1 })
    expect(sent).toHaveBeenCalledTimes(1)
    expect(harness.context.state.brewingStatus).toBe(status)
  })

  it.each([
    { _tag: 'insert-fuel', slot: 4 } as const,
    { _tag: 'collect', bottleIndex: 0 } as const,
    { _tag: 'drink', slot: 4 } as const,
  ])('retains $._tag while a stale open is retried', async (action) => {
    const harness = await makeMultiplayerClientHarness()
    const sent = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
    openStand(harness)
    Effect.runSync(harness.client.requestBrewing({ _tag: 'open' }))
    expect(Effect.runSync(harness.client.requestBrewing(action))).toBe(true)
    harness.deliver({ _tag: 'BrewingCommandRejected', commandId: harness.commandIds.commandIdFor('brewing', 1), revision: 1, reason: 'stale-revision' })
    expect(sent).toHaveBeenCalledTimes(2)
    expect(sent).toHaveBeenLastCalledWith(expect.objectContaining({ _tag: 'BrewingCommand', action: { _tag: 'open' } }))
    harness.deliver({ _tag: 'BrewingCommandAccepted', commandId: harness.commandIds.commandIdFor('brewing', 2), revision: 2 })
    expect(sent).toHaveBeenCalledTimes(3)
    expect(sent).toHaveBeenLastCalledWith(expect.objectContaining(action._tag === 'drink'
      ? { _tag: 'DrinkPotionCommand', slot: action.slot, expectedRevision: 2 }
      : { _tag: 'BrewingCommand', action, expectedRevision: 2 }))
  })

  it.each([
    { _tag: 'insert-fuel', slot: 4 } as const,
    { _tag: 'collect', bottleIndex: 0 } as const,
    { _tag: 'drink', slot: 4 } as const,
  ])('keeps only the first $._tag action while a stand opens', async (action) => {
    const harness = await makeMultiplayerClientHarness()
    const sent = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
    openStand(harness)
    Effect.runSync(harness.client.requestBrewing({ _tag: 'open' }))
    expect(Effect.runSync(harness.client.requestBrewing(action))).toBe(true)
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'collect', bottleIndex: 1 }))).toBe(false)
    harness.deliver({ _tag: 'BrewingCommandAccepted', commandId: harness.commandIds.commandIdFor('brewing', 1), revision: 1 })
    expect(sent).toHaveBeenCalledTimes(2)
    expect(sent).toHaveBeenLastCalledWith(expect.objectContaining(action._tag === 'drink'
      ? { _tag: 'DrinkPotionCommand', slot: action.slot }
      : { _tag: 'BrewingCommand', action }))
  })

  it.each([
    { _tag: 'collect', bottleIndex: 0 } as const,
    { _tag: 'drink', slot: 4 } as const,
  ])('sends $._tag after a deferred open behind another command', async (action) => {
    const harness = await makeMultiplayerClientHarness()
    const sent = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
    Effect.runSync(harness.client.requestBrewing({ _tag: 'drink', slot: 0 }))
    openStand(harness, OTHER_STAND)
    Effect.runSync(harness.client.requestBrewing({ _tag: 'open' }))
    expect(Effect.runSync(harness.client.requestBrewing(action))).toBe(true)
    harness.deliver({ _tag: 'DrinkPotionCommandAccepted', commandId: harness.commandIds.commandIdFor('brewing', 1), revision: 1 })
    expect(sent).toHaveBeenLastCalledWith(expect.objectContaining({ _tag: 'BrewingCommand', action: { _tag: 'open' } }))
    harness.deliver({ _tag: 'BrewingCommandAccepted', commandId: harness.commandIds.commandIdFor('brewing', 2), revision: 2 })
    expect(sent).toHaveBeenCalledTimes(3)
    expect(sent).toHaveBeenLastCalledWith(expect.objectContaining(action._tag === 'drink'
      ? { _tag: 'DrinkPotionCommand', slot: action.slot, expectedRevision: 2 }
      : { _tag: 'BrewingCommand', action, at: OTHER_STAND, expectedRevision: 2 }))
  })

  it.each([
    { _tag: 'collect', bottleIndex: 0 } as const,
    { _tag: 'drink', slot: 4 } as const,
  ])('retains $._tag for a reopened stand when the preceding operation is rejected', async (action) => {
    const harness = await makeMultiplayerClientHarness()
    const sent = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
    openStand(harness)
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'insert-fuel', slot: 4 }))).toBe(true)
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'open' }))).toBe(false)
    expect(Effect.runSync(harness.client.requestBrewing(action))).toBe(true)
    harness.deliver({ _tag: 'BrewingCommandRejected', commandId: harness.commandIds.commandIdFor('brewing', 1), revision: 1, reason: 'no-room' })
    expect(sent).toHaveBeenLastCalledWith(expect.objectContaining({ _tag: 'BrewingCommand', action: { _tag: 'open' } }))
    harness.deliver({ _tag: 'BrewingCommandAccepted', commandId: harness.commandIds.commandIdFor('brewing', 2), revision: 2 })
    expect(sent).toHaveBeenCalledTimes(3)
    expect(sent).toHaveBeenLastCalledWith(expect.objectContaining(action._tag === 'drink'
      ? { _tag: 'DrinkPotionCommand', slot: action.slot }
      : { _tag: 'BrewingCommand', action }))
  })

  it.each([
    { _tag: 'collect', bottleIndex: 0 } as const,
    { _tag: 'drink', slot: 4 } as const,
  ])('does not retain $._tag before the handshake', async (action) => {
    const harness = await makeMultiplayerClientHarness()
    const sent = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
    harness.context.state.multiplayerHandshakeComplete = false
    openStand(harness)
    Effect.runSync(harness.client.requestBrewing({ _tag: 'open' }))
    expect(Effect.runSync(harness.client.requestBrewing(action))).toBe(false)
    harness.context.state.multiplayerHandshakeComplete = true
    Effect.runSync(harness.client.drainMultiplayerInbound())
    harness.deliver({ _tag: 'BrewingCommandAccepted', commandId: harness.commandIds.commandIdFor('brewing', 1), revision: 1 })
    expect(sent).toHaveBeenCalledTimes(1)
  })

  it.each([
    { _tag: 'collect', bottleIndex: 0 } as const,
    { _tag: 'drink', slot: 4 } as const,
  ].flatMap((action) => (['close', 'switch', 'reject'] as const).map((reason) => ({ action, reason }))))(
    'discards pending $action._tag on $reason', async ({ action, reason }) => {
      const harness = await makeMultiplayerClientHarness()
      const sent = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
      openStand(harness)
      Effect.runSync(harness.client.requestBrewing({ _tag: 'open' }))
      expect(Effect.runSync(harness.client.requestBrewing(action))).toBe(true)
      if (reason === 'close') {
        harness.context.state.brewingOpen.set(false)
        harness.context.state.activeBrewingStandAt = undefined
      }
      if (reason === 'switch') {
        openStand(harness, OTHER_STAND)
        Effect.runSync(harness.client.requestBrewing({ _tag: 'open' }))
      }
      harness.deliver(reason === 'reject'
        ? { _tag: 'BrewingCommandRejected', commandId: harness.commandIds.commandIdFor('brewing', 1), revision: 1, reason: 'no-room' }
        : { _tag: 'BrewingCommandAccepted', commandId: harness.commandIds.commandIdFor('brewing', 1), revision: 1 })
      if (reason === 'switch') {
        harness.deliver({ _tag: 'BrewingCommandAccepted', commandId: harness.commandIds.commandIdFor('brewing', 2), revision: 1 })
      }
      expect(sent).toHaveBeenCalledTimes(reason === 'switch' ? 2 : 1)
      expect(sent.mock.calls.filter(([message]) => message._tag === 'DrinkPotionCommand')).toHaveLength(0)
      expect(sent.mock.calls.filter(([message]) => message._tag === 'BrewingCommand' && message.action._tag === 'collect')).toHaveLength(0)
    },
  )

  it.each(['close', 'switch', 'reject'] as const)('discards a pending collect selection on %s', async (reason) => {
    const harness = await makeMultiplayerClientHarness()
    const sent = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
    openStand(harness)
    Effect.runSync(harness.client.requestBrewing({ _tag: 'open' }))
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'collect-selection', bottleIndex: undefined }))).toBe(true)
    if (reason === 'close') {
      harness.context.state.brewingOpen.set(false)
      harness.context.state.activeBrewingStandAt = undefined
    }
    if (reason === 'switch') {
      openStand(harness, OTHER_STAND)
      Effect.runSync(harness.client.requestBrewing({ _tag: 'open' }))
    }
    harness.deliver(reason === 'reject'
      ? { _tag: 'BrewingCommandRejected', commandId: harness.commandIds.commandIdFor('brewing', 1), revision: 1, reason: 'no-room' }
      : { _tag: 'BrewingCommandAccepted', commandId: harness.commandIds.commandIdFor('brewing', 1), revision: 1 })
    if (reason === 'switch') harness.deliver({ _tag: 'BrewingCommandAccepted', commandId: harness.commandIds.commandIdFor('brewing', 2), revision: 1 })
    expect(sent).toHaveBeenCalledTimes(reason === 'switch' ? 2 : 1)
    expect(sent.mock.calls.filter(([message]) => message._tag === 'BrewingCommand' && message.action._tag === 'collect')).toHaveLength(0)
  })

  it('sends a brewing insert requested while the open command is pending', async () => {
    const harness = await makeMultiplayerClientHarness()
    const sent = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
    openStand(harness)
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'open' }))).toBe(true)
    Effect.runSync(harness.client.requestBrewing({ _tag: 'insert-bottle', slot: 4, bottleIndex: 0 }))
    expect(sent).toHaveBeenCalledTimes(1)
    harness.deliver({ _tag: 'BrewingCommandAccepted', commandId: harness.commandIds.commandIdFor('brewing', 1), revision: 1 })
    expect(sent).toHaveBeenLastCalledWith(expect.objectContaining({
      _tag: 'BrewingCommand', action: { _tag: 'insert-bottle', slot: 4, bottleIndex: 0 }, at: OPEN_STAND, expectedRevision: 1,
    }))
    expect(sent).toHaveBeenCalledTimes(2)
  })

  it.each(['close', 'rejected', 'disconnected'] as const)('discards a waiting brewing insert when %s', async (reason) => {
    const harness = await makeMultiplayerClientHarness()
    const sent = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
    openStand(harness)
    Effect.runSync(harness.client.requestBrewing({ _tag: 'open' }))
    Effect.runSync(harness.client.requestBrewing({ _tag: 'insert-fuel', slot: 4 }))
    if (reason === 'close') {
      harness.context.state.brewingOpen.set(false)
      harness.context.state.activeBrewingStandAt = undefined
    }
    if (reason === 'disconnected') harness.context.state.multiplayerClosed = true
    harness.deliver(reason === 'rejected'
      ? { _tag: 'BrewingCommandRejected', commandId: harness.commandIds.commandIdFor('brewing', 1), revision: 1, reason: 'no-room' }
      : { _tag: 'BrewingCommandAccepted', commandId: harness.commandIds.commandIdFor('brewing', 1), revision: 1 })
    expect(sent).toHaveBeenCalledTimes(1)
  })

  it('discards a waiting insert when the same stand is closed and reopened', async () => {
    const harness = await makeMultiplayerClientHarness()
    const sent = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
    openStand(harness)
    Effect.runSync(harness.client.requestBrewing({ _tag: 'open' }))
    Effect.runSync(harness.client.requestBrewing({ _tag: 'insert-fuel', slot: 4 }))
    harness.context.state.brewingOpen.set(false)
    harness.context.state.activeBrewingStandAt = undefined
    openStand(harness)
    Effect.runSync(harness.client.requestBrewing({ _tag: 'open' }))
    harness.deliver({ _tag: 'BrewingCommandAccepted', commandId: harness.commandIds.commandIdFor('brewing', 1), revision: 1 })
    harness.deliver({ _tag: 'BrewingCommandAccepted', commandId: harness.commandIds.commandIdFor('brewing', 2), revision: 1 })
    expect(sent).toHaveBeenCalledTimes(2)
    expect(sent).toHaveBeenLastCalledWith(expect.objectContaining({ at: OPEN_STAND, action: { _tag: 'open' } }))
  })

  it('bounds waiting brewing inserts to one', async () => {
    const harness = await makeMultiplayerClientHarness()
    openStand(harness)
    Effect.runSync(harness.client.requestBrewing({ _tag: 'open' }))
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'insert-fuel', slot: 4 }))).toBe(true)
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'insert-ingredient', slot: 5 }))).toBe(false)
  })

  it('reports a waiting operation when collect precedes another insert', async () => {
    const harness = await makeMultiplayerClientHarness()
    openStand(harness)
    Effect.runSync(harness.client.requestBrewing({ _tag: 'open' }))
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'collect', bottleIndex: 0 }))).toBe(true)
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'insert-fuel', slot: 4 }))).toBe(false)
    expect(harness.context.state.brewingStatus).toBe('Cannot use brewing stand: another operation is waiting')
  })

  it('retains the insert for a deferred open when the preceding insert is rejected', async () => {
    const harness = await makeMultiplayerClientHarness()
    const sent = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
    openStand(harness)
    Effect.runSync(harness.client.requestBrewing({ _tag: 'insert-fuel', slot: 4 }))
    Effect.runSync(harness.client.requestBrewing({ _tag: 'open' }))
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'insert-fuel', slot: 4 }))).toBe(true)
    harness.deliver({ _tag: 'BrewingCommandRejected', commandId: harness.commandIds.commandIdFor('brewing', 1), revision: 1, reason: 'no-room' })
    harness.deliver({ _tag: 'BrewingCommandAccepted', commandId: harness.commandIds.commandIdFor('brewing', 2), revision: 2 })
    expect(sent).toHaveBeenCalledTimes(3)
    expect(sent).toHaveBeenLastCalledWith(expect.objectContaining({ _tag: 'BrewingCommand', action: { _tag: 'insert-fuel', slot: 4 }, at: OPEN_STAND }))
  })

  it.each(['accept', 'close', 'switch', 'reject'] as const)('keeps the first insert for the reopened stand after an old collect rejects: %s', async (outcome) => {
    const harness = await makeMultiplayerClientHarness()
    const sent = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
    openStand(harness)
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'collect', bottleIndex: 0 }))).toBe(true)
    harness.context.state.brewingOpen.set(false)
    harness.context.state.activeBrewingStandAt = undefined
    openStand(harness)
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'open' }))).toBe(false)
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'insert-fuel', slot: 4 }))).toBe(true)
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'collect', bottleIndex: 1 }))).toBe(false)
    harness.deliver({ _tag: 'BrewingCommandRejected', commandId: harness.commandIds.commandIdFor('brewing', 1), revision: 1, reason: 'no-room' })
    expect(sent).toHaveBeenCalledTimes(2)
    expect(sent).toHaveBeenLastCalledWith(expect.objectContaining({ action: { _tag: 'open' }, at: OPEN_STAND }))
    if (outcome === 'close') {
      harness.context.state.brewingOpen.set(false)
      harness.context.state.activeBrewingStandAt = undefined
    }
    if (outcome === 'switch') {
      openStand(harness, OTHER_STAND)
      Effect.runSync(harness.client.requestBrewing({ _tag: 'open' }))
    }
    harness.deliver(outcome === 'reject'
      ? { _tag: 'BrewingCommandRejected', commandId: harness.commandIds.commandIdFor('brewing', 2), revision: 2, reason: 'no-room' }
      : { _tag: 'BrewingCommandAccepted', commandId: harness.commandIds.commandIdFor('brewing', 2), revision: 2 })
    if (outcome === 'switch') harness.deliver({ _tag: 'BrewingCommandAccepted', commandId: harness.commandIds.commandIdFor('brewing', 3), revision: 2 })
    expect(sent).toHaveBeenCalledTimes(outcome === 'accept' || outcome === 'switch' ? 3 : 2)
    expect(sent.mock.calls.filter(([command]) => command._tag === 'BrewingCommand' && command.action._tag === 'insert-fuel')).toHaveLength(outcome === 'accept' ? 1 : 0)
    if (outcome === 'accept') expect(sent).toHaveBeenLastCalledWith(expect.objectContaining({ at: OPEN_STAND, action: { _tag: 'insert-fuel', slot: 4 }, expectedRevision: 2 }))
  })

  it('opens the stand before sending an insert queued before the handshake', async () => {
    const harness = await makeMultiplayerClientHarness()
    const sent = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
    openStand(harness)
    harness.context.state.multiplayerHandshakeComplete = false
    Effect.runSync(harness.client.requestBrewing({ _tag: 'open' }))
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'insert-fuel', slot: 4 }))).toBe(true)
    expect(sent).not.toHaveBeenCalled()
    harness.context.state.multiplayerHandshakeComplete = true
    Effect.runSync(harness.client.drainMultiplayerInbound())
    expect(sent).toHaveBeenLastCalledWith(expect.objectContaining({ action: { _tag: 'open' } }))
    harness.deliver({ _tag: 'BrewingCommandAccepted', commandId: harness.commandIds.commandIdFor('brewing', 1), revision: 1 })
    expect(sent).toHaveBeenLastCalledWith(expect.objectContaining({ action: { _tag: 'insert-fuel', slot: 4 } }))
  })

  it('retains a waiting insert when the pending drink is rejected', async () => {
    const harness = await makeMultiplayerClientHarness()
    const sent = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
    Effect.runSync(harness.client.requestBrewing({ _tag: 'drink', slot: 0 }))
    openStand(harness, OTHER_STAND)
    Effect.runSync(harness.client.requestBrewing({ _tag: 'open' }))
    Effect.runSync(harness.client.requestBrewing({ _tag: 'insert-fuel', slot: 4 }))
    harness.deliver({ _tag: 'DrinkPotionCommandRejected', commandId: harness.commandIds.commandIdFor('brewing', 1), revision: 1, reason: 'no-room' })
    expect(sent).toHaveBeenLastCalledWith(expect.objectContaining({ action: { _tag: 'open' } }))
    harness.deliver({ _tag: 'BrewingCommandAccepted', commandId: harness.commandIds.commandIdFor('brewing', 2), revision: 1 })
    expect(sent).toHaveBeenCalledTimes(3)
    expect(sent).toHaveBeenLastCalledWith(expect.objectContaining({ at: OTHER_STAND, action: { _tag: 'insert-fuel', slot: 4 } }))
  })

  it('retains an insert at another stand when the previous stand rejects its command', async () => {
    const harness = await makeMultiplayerClientHarness()
    const sent = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
    openStand(harness)
    Effect.runSync(harness.client.requestBrewing({ _tag: 'collect', bottleIndex: 0 }))
    openStand(harness, OTHER_STAND)
    Effect.runSync(harness.client.requestBrewing({ _tag: 'open' }))
    Effect.runSync(harness.client.requestBrewing({ _tag: 'insert-fuel', slot: 4 }))
    harness.deliver({ _tag: 'BrewingCommandRejected', commandId: harness.commandIds.commandIdFor('brewing', 1), revision: 1, reason: 'no-room' })
    expect(sent).toHaveBeenLastCalledWith(expect.objectContaining({ at: OTHER_STAND, action: { _tag: 'open' } }))
    harness.deliver({ _tag: 'BrewingCommandAccepted', commandId: harness.commandIds.commandIdFor('brewing', 2), revision: 1 })
    expect(sent).toHaveBeenCalledTimes(3)
    expect(sent).toHaveBeenLastCalledWith(expect.objectContaining({ at: OTHER_STAND, action: { _tag: 'insert-fuel', slot: 4 } }))
  })

  it('drops a waiting insert if its inventory slot changes', async () => {
    const harness = await makeMultiplayerClientHarness()
    const sent = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
    harness.deliver({ _tag: 'PlayerInventoryDelta', revision: 1, world: OVERWORLD, player: harness.localPlayer, state: inventoryWith({ item: 'blaze_powder', count: 1 }) })
    openStand(harness)
    Effect.runSync(harness.client.requestBrewing({ _tag: 'open' }))
    Effect.runSync(harness.client.requestBrewing({ _tag: 'insert-fuel', slot: 0 }))
    harness.deliver({ _tag: 'PlayerInventoryDelta', revision: 2, world: OVERWORLD, player: harness.localPlayer, state: inventoryWith({ item: 'sugar', count: 1 }) })
    harness.deliver({ _tag: 'BrewingCommandAccepted', commandId: harness.commandIds.commandIdFor('brewing', 1), revision: 2 })
    expect(sent).toHaveBeenCalledTimes(1)
    expect(harness.context.state.brewingStatus).toBe('Cannot insert item: inventory changed')
  })

  it('chooses an empty bottle slot from the server state received while opening', async () => {
    const harness = await makeMultiplayerClientHarness()
    const sent = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
    openStand(harness)
    Effect.runSync(harness.client.requestBrewing({ _tag: 'open' }))
    Effect.runSync(harness.client.requestBrewing({ _tag: 'insert-bottle', slot: 4, bottleIndex: 0 }))
    harness.deliver(brewingStandDelta(0, OPEN_STAND, brewingStand()))
    harness.deliver({ _tag: 'BrewingCommandAccepted', commandId: harness.commandIds.commandIdFor('brewing', 1), revision: 0 })
    expect(sent).toHaveBeenLastCalledWith(expect.objectContaining({ action: { _tag: 'insert-bottle', slot: 4, bottleIndex: 1 } }))
  })

  it('sends one brewing command at a time and settles it on its own result', async () => {
    const harness = await makeMultiplayerClientHarness()
    const enqueueOutbound = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
    const renderBrewingUi = vi.spyOn(harness.context.callbacks, 'renderBrewingUi')
    openStand(harness)

    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'insert-bottle', slot: 4, bottleIndex: 2 }))).toBe(true)
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'drink', slot: 0 }))).toBe(false)
    expect(harness.context.state.brewingStatus).toBe('Waiting for the multiplayer server...')
    expect(enqueueOutbound).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      _tag: 'BrewingCommand', action: { _tag: 'insert-bottle', slot: 4, bottleIndex: 2 }, at: OPEN_STAND, expectedRevision: 0,
    }))

    harness.deliver({ _tag: 'BrewingCommandAccepted', commandId: CommandId.make('another-command'), revision: 1 })
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'drink', slot: 0 }))).toBe(false)

    harness.deliver({ _tag: 'BrewingCommandAccepted', commandId: harness.commandIds.commandIdFor('brewing', 1), revision: 2 })
    expect(harness.context.state.brewingStatus).toBe('')
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'collect', bottleIndex: 0 }))).toBe(true)
    expect(enqueueOutbound).toHaveBeenLastCalledWith(expect.objectContaining({
      action: { _tag: 'collect', bottleIndex: 0 }, commandId: harness.commandIds.commandIdFor('brewing', 2), expectedRevision: 2,
    }))

    harness.deliver({ _tag: 'BrewingCommandRejected', commandId: harness.commandIds.commandIdFor('brewing', 2), reason: 'no-room', revision: 3 })
    expect(harness.context.state.brewingStatus).toBe('Cannot use brewing stand: no-room')
    expect(harness.canvasAttributes.get('data-multiplayer-revision')).toBe('3')
    // Two refusals while waiting, then one render per settled result.
    expect(renderBrewingUi).toHaveBeenCalledTimes(4)
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'drink', slot: 0 }))).toBe(true)
  })

  it('shows a waiting status instead of sending before the handshake completes', async () => {
    const harness = await makeMultiplayerClientHarness()
    const enqueueOutbound = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
    openStand(harness)
    harness.context.state.multiplayerHandshakeComplete = false

    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'drink', slot: 0 }))).toBe(false)

    expect(harness.context.state.brewingStatus).toBe('Waiting for the multiplayer server...')
    expect(enqueueOutbound).not.toHaveBeenCalled()
  })

  it('drinks without an open stand and settles only the matching reply', async () => {
    const harness = await makeMultiplayerClientHarness()
    const enqueueOutbound = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'drink', slot: 4 }))).toBe(true)
    expect(enqueueOutbound).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      _tag: 'DrinkPotionCommand', commandId: harness.commandIds.commandIdFor('brewing', 1), slot: 4, expectedRevision: 0,
    }))
    harness.deliver({ _tag: 'DrinkPotionCommandAccepted', commandId: CommandId.make('other'), revision: 1 })
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'drink', slot: 4 }))).toBe(false)
    harness.deliver({ _tag: 'DrinkPotionCommandRejected', commandId: harness.commandIds.commandIdFor('brewing', 1), reason: 'no-room', revision: 2 })
    expect(harness.context.state.brewingStatus).toBe('Cannot drink potion: no-room')
    expect(harness.canvasAttributes.get('data-multiplayer-revision')).toBe('2')
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'drink', slot: 4 }))).toBe(true)
  })

  it('retries a stale drink after the matching inventory snapshot and accepts it', async () => {
    const harness = await makeMultiplayerClientHarness()
    const sent = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
    const potion = { item: 'potion_of_regeneration', count: 1 }
    harness.deliver({ _tag: 'PlayerInventoryDelta', revision: 1, world: OVERWORLD, player: harness.localPlayer, state: inventoryWith(potion) })
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'drink', slot: 0 }))).toBe(true)
    harness.deliver({ _tag: 'DrinkPotionCommandRejected', commandId: harness.commandIds.commandIdFor('brewing', 1), reason: 'stale-revision', revision: 2 })
    expect(sent.mock.calls.map(([message]) => message._tag)).toEqual(['DrinkPotionCommand', 'AuthoritativeResyncRequest'])
    harness.deliver({ ...authoritativeSnapshot(harness.localPlayer, []), inventories: [{ player: harness.localPlayer, state: inventoryWith(potion) }] })
    expect(sent).toHaveBeenLastCalledWith(expect.objectContaining({ _tag: 'DrinkPotionCommand', expectedRevision: 3, slot: 0, commandId: harness.commandIds.commandIdFor('brewing', 2) }))
    harness.deliver({ _tag: 'DrinkPotionCommandAccepted', commandId: harness.commandIds.commandIdFor('brewing', 2), revision: 4 })
    expect(harness.context.state.brewingStatus).toBe('')
  })

  it('does not retry a stale drink when the potion in its slot changed', async () => {
    const harness = await makeMultiplayerClientHarness()
    const sent = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
    harness.deliver({ _tag: 'PlayerInventoryDelta', revision: 1, world: OVERWORLD, player: harness.localPlayer, state: inventoryWith({ item: 'potion_of_regeneration', count: 1 }) })
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'drink', slot: 0 }))).toBe(true)
    harness.deliver({ _tag: 'DrinkPotionCommandRejected', commandId: harness.commandIds.commandIdFor('brewing', 1), reason: 'stale-revision', revision: 2 })
    harness.deliver({ ...authoritativeSnapshot(harness.localPlayer, []), inventories: [{ player: harness.localPlayer, state: inventoryWith({ item: 'potion_of_poison', count: 1 }) }] })
    expect(sent.mock.calls.map(([message]) => message._tag)).toEqual(['DrinkPotionCommand', 'AuthoritativeResyncRequest'])
    expect(harness.context.state.brewingStatus).toBe('Cannot drink potion: stale-revision')
  })

  it('stops retrying a stale drink after three retries', async () => {
    const harness = await makeMultiplayerClientHarness()
    const sent = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
    const potion = { item: 'potion_of_regeneration', count: 1 }
    harness.deliver({ _tag: 'PlayerInventoryDelta', revision: 1, world: OVERWORLD, player: harness.localPlayer, state: inventoryWith(potion) })
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'drink', slot: 0 }))).toBe(true)
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const revision = attempt * 2
      harness.deliver({ _tag: 'DrinkPotionCommandRejected', commandId: harness.commandIds.commandIdFor('brewing', attempt), reason: 'stale-revision', revision })
      if (attempt < 4) harness.deliver({ ...authoritativeSnapshot(harness.localPlayer, []), revision: revision + 1, inventories: [{ player: harness.localPlayer, state: inventoryWith(potion) }] })
    }
    expect(sent.mock.calls.filter(([message]) => message._tag === 'DrinkPotionCommand')).toHaveLength(4)
    expect(sent.mock.calls.filter(([message]) => message._tag === 'AuthoritativeResyncRequest')).toHaveLength(3)
    expect(harness.context.state.brewingStatus).toBe('Cannot drink potion: stale-revision')
  })

  it('re-sends a stale brewing command with the revision the rejection carried', async () => {
    const harness = await makeMultiplayerClientHarness()
    const enqueueOutbound = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
    openStand(harness)
    const action: BrewingAction = { _tag: 'insert-bottle', slot: 4, bottleIndex: 1 }

    expect(Effect.runSync(harness.client.requestBrewing(action))).toBe(true)
    // The server ticks a brewing stand between the send and its receipt.
    harness.deliver(brewingStandDelta(5, OTHER_STAND, brewingStand()))
    harness.deliver({ _tag: 'BrewingCommandRejected', commandId: harness.commandIds.commandIdFor('brewing', 1), reason: 'stale-revision', revision: 6 })

    expect(enqueueOutbound.mock.calls.map(([command]) => command)).toEqual([
      expect.objectContaining({ action, commandId: harness.commandIds.commandIdFor('brewing', 1), expectedRevision: 0 }),
      expect.objectContaining({ action, commandId: harness.commandIds.commandIdFor('brewing', 2), expectedRevision: 6 }),
    ])
    expect(harness.context.state.brewingStatus).toBe('')

    harness.deliver({ _tag: 'BrewingCommandAccepted', commandId: harness.commandIds.commandIdFor('brewing', 2), revision: 7 })
    expect(harness.context.state.brewingStatus).toBe('')
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'collect', bottleIndex: 1 }))).toBe(true)
  })

  it('retries collect only after its matching stale rejection and ignores old results after acceptance', async () => {
    const harness = await makeMultiplayerClientHarness()
    const sent = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
    openStand(harness)
    const action = { _tag: 'collect', bottleIndex: 0 } as const
    expect(Effect.runSync(harness.client.requestBrewing(action))).toBe(true)
    harness.deliver({ _tag: 'BrewingCommandRejected', commandId: harness.commandIds.commandIdFor('brewing', 1), reason: 'stale-revision', revision: 6 })
    expect(sent.mock.calls.map(([command]) => command)).toEqual([
      expect.objectContaining({ action, commandId: harness.commandIds.commandIdFor('brewing', 1), expectedRevision: 0 }),
      expect.objectContaining({ action, commandId: harness.commandIds.commandIdFor('brewing', 2), expectedRevision: 6 }),
    ])
    harness.deliver({ _tag: 'BrewingCommandAccepted', commandId: harness.commandIds.commandIdFor('brewing', 2), revision: 7 })
    harness.deliver({ _tag: 'BrewingCommandRejected', commandId: harness.commandIds.commandIdFor('brewing', 1), reason: 'stale-revision', revision: 6 })
    harness.deliver({ _tag: 'BrewingCommandAccepted', commandId: harness.commandIds.commandIdFor('brewing', 2), revision: 7 })
    expect(sent).toHaveBeenCalledTimes(2)
  })

  it('re-sends a stale command to its own stand and then opens the stand switched to', async () => {
    const harness = await makeMultiplayerClientHarness()
    const enqueueOutbound = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
    openStand(harness)
    const action: BrewingAction = { _tag: 'insert-ingredient', slot: 4 }
    expect(Effect.runSync(harness.client.requestBrewing(action))).toBe(true)

    openStand(harness, OTHER_STAND)
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'open' }))).toBe(false)
    harness.deliver({ _tag: 'BrewingCommandRejected', commandId: harness.commandIds.commandIdFor('brewing', 1), reason: 'stale-revision', revision: 6 })
    harness.deliver({ _tag: 'BrewingCommandAccepted', commandId: harness.commandIds.commandIdFor('brewing', 2), revision: 7 })

    expect(enqueueOutbound.mock.calls.map(([command]) => command)).toEqual([
      expect.objectContaining({ action, at: OPEN_STAND }),
      expect.objectContaining({ action, at: OPEN_STAND, expectedRevision: 6 }),
      expect.objectContaining({ action: { _tag: 'open' }, at: OTHER_STAND, expectedRevision: 7 }),
    ])
  })

  it('keeps the stale re-send limit while further requests are refused', async () => {
    const harness = await makeMultiplayerClientHarness()
    const enqueueOutbound = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
    openStand(harness)
    const action: BrewingAction = { _tag: 'collect', bottleIndex: 0 }
    expect(Effect.runSync(harness.client.requestBrewing(action))).toBe(true)

    for (let sent = 1; sent <= BREWING_STALE_RETRY_LIMIT + 1; sent += 1) {
      expect(Effect.runSync(harness.client.requestBrewing(action))).toBe(false)
      harness.deliver({ _tag: 'BrewingCommandRejected', commandId: harness.commandIds.commandIdFor('brewing', sent), reason: 'stale-revision', revision: sent })
    }

    expect(enqueueOutbound).toHaveBeenCalledTimes(BREWING_STALE_RETRY_LIMIT + 1)
    expect(harness.context.state.brewingStatus).toBe('Cannot use brewing stand: stale-revision')
  })

  it('stops re-sending a stale brewing command at the limit and shows the rejection', async () => {
    const harness = await makeMultiplayerClientHarness()
    const enqueueOutbound = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
    openStand(harness)

    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'collect', bottleIndex: 0 }))).toBe(true)
    for (let attempt = 1; attempt <= BREWING_STALE_RETRY_LIMIT + 1; attempt += 1) {
      harness.deliver({
        _tag: 'BrewingCommandRejected',
        commandId: harness.commandIds.commandIdFor('brewing', attempt),
        reason: 'stale-revision',
        revision: attempt,
      })
    }

    expect(enqueueOutbound).toHaveBeenCalledTimes(BREWING_STALE_RETRY_LIMIT + 1)
    expect(harness.context.state.brewingStatus).toBe('Cannot use brewing stand: stale-revision')

    // A fresh request gets the full retry budget again.
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'collect', bottleIndex: 0 }))).toBe(true)
    harness.deliver({
      _tag: 'BrewingCommandRejected',
      commandId: harness.commandIds.commandIdFor('brewing', BREWING_STALE_RETRY_LIMIT + 2),
      reason: 'stale-revision',
      revision: 20,
    })
    expect(enqueueOutbound).toHaveBeenCalledTimes(BREWING_STALE_RETRY_LIMIT + 3)
  })

  it('does not re-send a brewing command rejected for another reason', async () => {
    const harness = await makeMultiplayerClientHarness()
    const enqueueOutbound = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
    openStand(harness)

    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'drink', slot: 0 }))).toBe(true)
    harness.deliver({ _tag: 'DrinkPotionCommandRejected', commandId: harness.commandIds.commandIdFor('brewing', 1), reason: 'missing-ingredients', revision: 1 })

    expect(enqueueOutbound).toHaveBeenCalledOnce()
    expect(harness.context.state.brewingStatus).toBe('Cannot drink potion: missing-ingredients')
  })

  it('shows an empty stand while loading one the server has not described', async () => {
    const harness = await makeMultiplayerClientHarness()
    openStand(harness)
    harness.deliver(brewingStandDelta(1, OPEN_STAND, brewingStand()))
    expect(slotNames(brewingOwner(harness).state).ingredient).toEqual(['nether_wart', 1])

    openStand(harness, OTHER_STAND)
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'open' }))).toBe(true)

    expect(slotNames(brewingOwner(harness).state)).toEqual({
      bottles: [null, null, null], ingredient: null, fuel: null, fuelCharges: 0, brewProgressSecs: 0,
    })
    expect(harness.context.state.brewingStatus).toBe('Loading brewing stand...')

    harness.deliver(brewingStandDelta(1, OTHER_STAND, brewingStand({ ingredient: { item: 'sugar', count: 1 }, brewProgressSecs: 0 })))
    expect(slotNames(brewingOwner(harness).state).ingredient).toEqual(['sugar', 1])
    expect(harness.context.state.brewingStatus).toBe('')
  })

  it('forgets the brewing stands it learnt before a realm transfer', async () => {
    const harness = await makeMultiplayerClientHarness()
    harness.deliver(brewingStandDelta(1, OPEN_STAND, brewingStand()))
    const transfer = (from: WorldId, to: WorldId): NetworkMessage => ({
      _tag: 'RealmTransferSnapshot',
      commandId: CommandId.make(`portal-${String(to)}`),
      player: harness.localPlayer,
      fromWorld: from,
      destinationWorld: to,
      at: { x: 8, y: 70, z: 8 },
      facing: { yawRadians: 0, pitchRadians: 0 },
      worldSnapshot: { _tag: 'WorldSnapshot', revision: 3, seed: 1, world: to, blocks: [], levers: [], players: [], poweredRails: [] },
      authoritativeSnapshot: { ...authoritativeSnapshot(harness.localPlayer, []), world: to },
    })

    harness.deliver(transfer(OVERWORLD, NETHER))
    harness.deliver(transfer(NETHER, OVERWORLD))
    expect(Effect.runSync(harness.world.player.dimension)).toBe('overworld')
    expect(harness.context.state.multiplayerRejection).toBe('')

    openStand(harness)
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'open' }))).toBe(true)

    expect(slotNames(brewingOwner(harness).state).bottles).toEqual([null, null, null])
    expect(harness.context.state.brewingStatus).toBe('Loading brewing stand...')
  })

  it.each<[string, BrewingAction | { readonly _tag: 'drink'; readonly slot: number }]>([
    ['bottle index 3', { _tag: 'collect', bottleIndex: 3 }],
    ['bottle index -1', { _tag: 'insert-bottle', slot: 0, bottleIndex: -1 }],
    ['a fractional bottle index', { _tag: 'collect', bottleIndex: 0.5 }],
    ['an inventory slot past the inventory', { _tag: 'drink', slot: INVENTORY_SLOT_COUNT }],
  ])('refuses %s before it reaches the outbound queue', async (_what, action) => {
    const harness = await makeMultiplayerClientHarness()
    const enqueueOutbound = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
    const reported = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    openStand(harness)

    expect(Effect.runSync(harness.client.requestBrewing(action))).toBe(false)

    expect(enqueueOutbound).not.toHaveBeenCalled()
    expect(reported).toHaveBeenCalledOnce()
    expect(harness.context.state.brewingStatus).toBe(action._tag === 'drink' ? 'Cannot drink potion: invalid-command' : 'Cannot send brewing command: invalid-command')
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'collect', bottleIndex: 2 }))).toBe(true)
  })

  it('sends nothing while no stand is open', async () => {
    const harness = await makeMultiplayerClientHarness()
    const enqueueOutbound = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
    harness.context.state.activeBrewingStandAt = OPEN_STAND

    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'open' }))).toBe(false)
    harness.context.state.brewingOpen.set(true)
    harness.context.state.activeBrewingStandAt = undefined
    expect(Effect.runSync(harness.client.requestBrewing({ _tag: 'open' }))).toBe(false)

    expect(enqueueOutbound).not.toHaveBeenCalled()
  })

  it('keeps the furnace station and the total burn time from the wire', async () => {
    const harness = await makeMultiplayerClientHarness()
    const furnaceId = JSON.stringify(['overworld', 1, 64, 2])

    harness.deliver({
      _tag: 'FurnaceDelta',
      revision: 1,
      world: OVERWORLD,
      state: {
        furnaceId,
        station: 'blast_furnace',
        input: { item: 'iron_ore', count: 1 },
        fuel: { item: 'coal', count: 3 },
        output: null,
        burnTicksRemaining: 800,
        burnTicksTotal: 1_600,
        cookTicks: 40,
      },
    })

    expect(harness.context.state.multiplayerRejection).toBe('')
    expect(harness.context.state.furnaceStates.get(furnaceId)?.state).toMatchObject({
      station: 'blast_furnace',
      fuelTimeRemainingSecs: 40,
      fuelTimeTotalSecs: 80,
      cookProgressSecs: 2,
    })
  })
})

describe('multiplayer block replication', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  const cell = blockPosition(BlockAxis(1), BlockAxis(64), BlockAxis(2))
  const stone = Option.getOrThrow(blockIdOf('stone'))
  const air = Option.getOrThrow(blockIdOf('air'))
  const state = Result.getOrThrow(encodeBlockState(stone, Result.getOrThrow(defaultBlockState(stone))))
  const airState = Result.getOrThrow(encodeBlockState(air, Result.getOrThrow(defaultBlockState(air))))
  const worldRevision = Schema.decodeUnknownSync(WorldRevisionSchema)
  const snapshot: NetworkMessage = {
    _tag: 'ReplicatedWorldSnapshot',
    world: OVERWORLD,
    revision: worldRevision(1),
    owners: [],
    blocks: [{ dimension: 'overworld', position: cell, reading: { _tag: 'Block', block: stone }, state }],
  }

  it('applies the edited blocks of a replicated snapshot and a removal over it', async () => {
    const harness = await makeMultiplayerClientHarness()
    harness.context.state.leverStates.set(
      harness.context.services.leverKeyOf({ dimension: 'overworld', position: cell }),
      { dimension: 'overworld', position: cell, active: true },
    )

    const { chunkStore } = harness.context.services.currentChunkContext()
    const setBlock = vi.spyOn(chunkStore, 'setBlock')
    vi.spyOn(chunkStore, 'getBlock').mockReturnValue(Effect.succeed({ _tag: 'Block', block: stone }))

    harness.deliver(snapshot)
    expect(setBlock.mock.calls).toEqual([[cell, stone]])
    expect(harness.context.state.leverStates.size).toBe(1)

    harness.deliver({
      _tag: 'ReplicatedWorldDelta',
      world: OVERWORLD,
      revision: worldRevision(2),
      changes: [],
      blockChanges: [{ dimension: 'overworld', position: cell, before: stone, beforeState: state, after: air, afterState: airState }],
    })

    expect(setBlock.mock.calls).toEqual([[cell, stone], [cell, air]])
    expect(harness.context.state.leverStates.size).toBe(0)
    expect(harness.calls.playedCues).toHaveLength(1)
    expect(harness.canvasAttributes.get('data-multiplayer-revision')).toBe('0')
  })

  it('removes only the furnace at a replicated block removal', async () => {
    const harness = await makeMultiplayerClientHarness()
    const furnace = Result.getOrThrow(emptyFurnace())
    const key = JSON.stringify(['overworld', 1, 64, 2])
    const otherKey = JSON.stringify(['overworld', 2, 64, 2])
    harness.deliver(snapshot)
    harness.context.state.furnaceStates.set(key, { dimension: 'overworld', position: cell, state: furnace })
    harness.context.state.furnaceStates.set(otherKey, { dimension: 'overworld', position: { x: 2, y: 64, z: 2 }, state: furnace })
    harness.deliver({
      _tag: 'ReplicatedWorldDelta', world: OVERWORLD, revision: worldRevision(2), changes: [],
      blockChanges: [{ dimension: 'overworld', position: cell, before: stone, beforeState: state, after: air, afterState: airState }],
    })
    expect([...harness.context.state.furnaceStates.keys()]).toEqual([otherKey])
  })
})

describe('multiplayer item throws and vehicle commands', () => {
  const setup = async (count = 5) => {
    const harness = await makeMultiplayerClientHarness()
    const enqueueOutbound = vi.spyOn(runtimeOf(harness).host, 'enqueueOutbound')
    const stock = (revision: number, left: number): void => harness.deliver({
      _tag: 'PlayerInventoryDelta', revision, world: OVERWORLD, player: harness.localPlayer,
      state: inventoryWith(left === 0 ? null : { item: 'stone', count: left }),
    })
    const accept = (scope: 'inventory' | 'entity', sequence: number, revision: number): void => harness.deliver({
      _tag: 'AuthoritativeCommandAccepted', commandId: harness.commandIds.commandIdFor(scope, sequence), revision, world: OVERWORLD,
    })
    const spawnDrop = (id: string, revision: number): void => harness.deliver({
      _tag: 'EntitySpawnDelta', revision, world: OVERWORLD,
      entity: { _tag: 'item-drop', entityId: EntityId.make(id), at: { x: 0.5, y: 64, z: 0.5 }, stack: { item: 'stone', count: 1 } },
    })
    const sent = () => enqueueOutbound.mock.calls.map(([message]) =>
      message._tag === 'PlayerInventoryCommand' || message._tag === 'VehicleCommand' ? message.action : message._tag)
    stock(1, count)
    return { harness, stock, accept, spawnDrop, sent, enqueueOutbound }
  }
  const dropItem = (count: number) => ({ _tag: 'drop-item', count, destination: 'world', source: 0 })

  it('queues a throw behind the open command and counts the stack when it is sent', async () => {
    const { harness, stock, accept, sent } = await setup()
    harness.client.sendItemThrow(0, 'one')
    harness.client.sendItemThrow(0, 'stack')
    harness.client.sendItemThrow(0, 'one')
    expect(sent()).toEqual([dropItem(1)])

    accept('inventory', 1, 2)
    stock(2, 4)
    expect(sent()).toEqual([dropItem(1), dropItem(4)])

    accept('inventory', 2, 3)
    stock(3, 0)
    expect(sent()).toHaveLength(2)
  })

  it('counts the stack again when a stale throw is sent after the resync', async () => {
    const { harness, sent } = await setup()
    harness.client.sendItemThrow(0, 'stack')
    harness.deliver({
      _tag: 'AuthoritativeCommandRejected', commandId: harness.commandIds.commandIdFor('inventory', 1),
      reason: 'stale-revision', resyncRequired: true, revision: 2, world: OVERWORLD,
    })
    harness.deliver({
      ...authoritativeSnapshot(harness.localPlayer, []),
      inventories: [{ player: harness.localPlayer, state: inventoryWith({ item: 'stone', count: 6 }) }],
    })
    expect(sent()).toEqual([dropItem(5), 'AuthoritativeResyncRequest', dropItem(6)])
  })

  it('settles a stale throw whose slot is empty after the resync', async () => {
    const { harness, sent } = await setup(1)
    harness.client.sendItemThrow(0, 'one')
    harness.deliver({
      _tag: 'AuthoritativeCommandRejected', commandId: harness.commandIds.commandIdFor('inventory', 1),
      reason: 'stale-revision', resyncRequired: true, revision: 2, world: OVERWORLD,
    })
    expect(harness.calls.slotCommandSettled).toEqual([])
    harness.deliver({
      ...authoritativeSnapshot(harness.localPlayer, []),
      inventories: [{ player: harness.localPlayer, state: inventoryWith(null) }],
    })
    expect(sent()).toEqual([dropItem(1), 'AuthoritativeResyncRequest'])
    expect(harness.calls.slotCommandSettled).toEqual([['inventory', false]])
  })

  it('sends a stale drop from another slot again as it was, not as the last throw', async () => {
    const { harness, stock, accept, sent } = await setup()
    harness.client.sendItemThrow(0, 'one')
    accept('inventory', 1, 2)
    stock(2, 4)
    const fromMain = { _tag: 'drop-item' as const, count: 3, destination: 'world' as const, source: 9 }
    harness.client.sendInventoryCommand(fromMain)
    harness.deliver({
      _tag: 'AuthoritativeCommandRejected', commandId: harness.commandIds.commandIdFor('inventory', 2),
      reason: 'stale-revision', resyncRequired: true, revision: 3, world: OVERWORLD,
    })
    harness.deliver(authoritativeSnapshot(harness.localPlayer, []))
    expect(sent()).toEqual([dropItem(1), fromMain, 'AuthoritativeResyncRequest', fromMain])
  })

  it.each([
    { worn: 'diamond_helmet', pressedAfter: 0 },
    { worn: 'diamond_helmet', pressedAfter: 1 },
    { worn: 'diamond_helmet', pressedAfter: 2 },
    { worn: 'iron_helmet', pressedAfter: 0 },
    { worn: 'iron_helmet', pressedAfter: 1 },
    { worn: 'iron_helmet', pressedAfter: 2 },
  ] as const)('keeps the $worn that swaps into the hand when Q was pressed after $pressedAfter of 3 commands', async ({ worn, pressedAfter }) => {
    const { harness, accept, sent } = await setup()
    type Helmet = 'diamond_helmet' | 'iron_helmet'
    const helmet = (item: Helmet) => ({ item, count: 1, durability: durabilityForItem(item) })
    const deliverSlots = (revision: number, hand: Helmet | null, free: Helmet | null): void => {
      const { slots, ...rest } = inventoryWith(hand === null ? null : helmet(hand))
      harness.deliver({
        _tag: 'PlayerInventoryDelta', revision, world: OVERWORLD, player: harness.localPlayer,
        state: { ...rest, slots: slots.map((slot, index) => index === 1 && free !== null ? helmet(free) : slot) },
      })
    }
    deliverSlots(2, 'iron_helmet', null)
    const swap = [
      { _tag: 'unequip-item', equipmentSlot: 'head', destination: 1 },
      { _tag: 'equip-item', source: 0, equipmentSlot: 'head' },
      { _tag: 'swap-items', source: 1, destination: 0 },
    ] as const
    const after = [['iron_helmet', worn], [null, worn], [worn, null]] as const
    const steps = createSlotCommandSteps()
    harness.onSlotCommandSettled(() => {
      const [channel, accepted] = harness.calls.slotCommandSettled.at(-1)!
      steps.settled(channel, accepted)
    })
    steps.start(swap.map((command) => ({
      channel: 'inventory', send: () => harness.client.sendInventoryCommand(command) ? 'sent' : 'busy',
    })))
    for (const [index, [hand, free]] of after.entries()) {
      if (index === pressedAfter) harness.client.sendItemThrow(0, 'one')
      accept('inventory', index + 1, index + 3)
      deliverSlots(index + 3, hand, free)
    }
    expect(sent()).toEqual(swap)

    harness.client.sendItemThrow(0, 'one')
    expect(sent()).toEqual([...swap, dropItem(1)])
  })

  it('throws nothing when the slot holds another item after the resync', async () => {
    const { harness, sent } = await setup()
    harness.client.sendItemThrow(0, 'one')
    harness.deliver({
      _tag: 'AuthoritativeCommandRejected', commandId: harness.commandIds.commandIdFor('inventory', 1),
      reason: 'stale-revision', resyncRequired: true, revision: 2, world: OVERWORLD,
    })
    harness.deliver({
      ...authoritativeSnapshot(harness.localPlayer, []),
      inventories: [{ player: harness.localPlayer, state: inventoryWith({ item: 'dirt', count: 6 }) }],
    })
    expect(sent()).toEqual([dropItem(1), 'AuthoritativeResyncRequest'])
  })

  it('takes no throw after the connection closed', async () => {
    const { harness, sent } = await setup()
    harness.context.state.multiplayerClosed = true
    harness.client.sendItemThrow(0, 'one')
    expect(sent()).toEqual([])
  })

  it('keeps one more attack on the same mob while an attack is open', async () => {
    const { harness, accept, sent } = await setup()
    for (const id of ['cow', 'cow', 'cow', 'pig']) {
      harness.client.sendEntityCommand({ _tag: 'EntityAttackCommand', entityId: EntityId.make(id), heldSlot: 0 })
    }
    for (const sequence of [1, 2, 3, 4]) accept('entity', sequence, sequence + 1)
    expect(sent()).toEqual(['EntityAttackCommand', 'EntityAttackCommand', 'EntityAttackCommand'])
  })

  it('keeps one more attack per player while an attack is open', async () => {
    const { harness, accept, sent, enqueueOutbound } = await setup()
    for (const target of [...Array<string>(20).fill('bob'), 'charlie']) {
      harness.client.sendEntityCommand({ _tag: 'PlayerAttackCommand', target: PlayerId.make(target), heldSlot: 0 })
    }
    expect(sent()).toEqual(['PlayerAttackCommand'])
    for (const sequence of [1, 2, 3, 4]) accept('entity', sequence, sequence + 1)
    expect(sent()).toEqual(['PlayerAttackCommand', 'PlayerAttackCommand', 'PlayerAttackCommand'])
    expect(enqueueOutbound.mock.calls.flatMap(([message]) => message._tag === 'PlayerAttackCommand' ? [message.target] : []))
      .toEqual(['bob', 'bob', 'charlie'])
  })

  it.each(['player', 'mob'] as const)('retries a stale %s attack without losing the queue', async (kind) => {
    const { harness, accept, enqueueOutbound } = await setup()
    const attack = (target: string): void => harness.client.sendEntityCommand(kind === 'player'
      ? { _tag: 'PlayerAttackCommand', target: PlayerId.make(target), heldSlot: 0 }
      : { _tag: 'EntityAttackCommand', entityId: EntityId.make(target), heldSlot: 0 })
    attack('first')
    attack('first')
    attack('second')
    harness.deliver({
      _tag: 'AuthoritativeCommandRejected', commandId: harness.commandIds.commandIdFor('entity', 1),
      reason: 'stale-revision', resyncRequired: true, revision: 2, world: OVERWORLD,
    })
    harness.deliver(authoritativeSnapshot(harness.localPlayer, []))
    accept('entity', 2, 4)
    const targets = enqueueOutbound.mock.calls.flatMap<string>(([message]) => {
      if (message._tag === 'PlayerAttackCommand') return [message.target]
      if (message._tag === 'EntityAttackCommand') return [message.entityId]
      return []
    })
    expect(targets).toEqual(['first', 'first', 'second'])
  })

  it('selects the slot the player moved to before the queued throw', async () => {
    const { harness, stock, accept, sent } = await setup()
    harness.client.sendItemThrow(0, 'one')
    harness.client.sendInventorySelection(4)
    harness.client.sendItemThrow(0, 'one')
    accept('inventory', 1, 2)
    stock(2, 4)
    accept('inventory', 2, 3)
    stock(3, 4)
    expect(sent()).toEqual([dropItem(1), { _tag: 'select-slot', slot: 4 }, dropItem(1)])
  })

  it('waits before asking again for a drop the server refused, and forgets the wait when the drop is gone', async () => {
    const { harness, accept, spawnDrop } = await setup()
    const { pickupRetryTicks } = harness.context.state
    vi.spyOn(harness.context.services, 'ticksTotal').mockReturnValue(7)
    spawnDrop('refused', 2)
    spawnDrop('taken', 3)
    for (const id of ['refused', 'taken']) harness.client.sendEntityCommand({ _tag: 'EntityPickupCommand', entityId: EntityId.make(id) })
    harness.deliver({
      _tag: 'AuthoritativeCommandRejected', commandId: harness.commandIds.commandIdFor('entity', 1),
      reason: 'invalid-command', resyncRequired: false, revision: 3, world: OVERWORLD,
    })
    accept('entity', 2, 4)
    expect([...pickupRetryTicks]).toEqual([['refused', 12]])

    harness.deliver({ _tag: 'EntityDespawnDelta', revision: 5, world: OVERWORLD, entityId: EntityId.make('refused') })
    expect(pickupRetryTicks.size).toBe(0)
  })

  it('does not send a vehicle action again while the same one is open or queued', async () => {
    const { harness, accept, sent } = await setup()
    const act = (action: 'dismount' | 'forward'): void => harness.client.sendEntityCommand({
      _tag: 'VehicleCommand',
      entityId: EntityId.make('boat'),
      action: action === 'dismount' ? action : { _tag: 'move', direction: action },
    })
    act('forward')
    act('forward')
    act('dismount')
    act('dismount')
    accept('entity', 1, 2)
    accept('entity', 2, 3)
    expect(sent()).toEqual([{ _tag: 'move', direction: 'forward' }, 'dismount'])
    act('dismount')
    expect(sent()).toHaveLength(3)
  })
})

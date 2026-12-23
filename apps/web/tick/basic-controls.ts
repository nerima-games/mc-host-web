import { position, PositionAxis, StackCount, type Position } from '@nerima-games/mc-kernel'
import { createCreativeFlightState } from '@nerima-games/mc-physics'
import type { InputAction, InputSnapshot } from '@nerima-games/mc-render'
import { targetBlockFromPlayerPose, type PlayerStorage, type SimFrameState } from '@nerima-games/mc-sim'
import type { Dimension } from '@nerima-games/mc-worldgen'
import { EYE_LEVEL_OFFSET, type EnchantedItem } from '@nerima-games/mx-gameplay'
import { Effect, Option, Ref, Result } from 'effect'

import type { DroppedItemMetadata } from '../dropped-item-metadata'
import { recordDroppedItemMetadata, slotDropFromPlayerStorage, type DeathDropSpawn } from '../player-death'

export const applyMovementAbilities = (
  simState: Pick<SimFrameState, 'sneakIntent' | 'flightAllowed' | 'flight'>,
  input: Readonly<{
    held: (action: InputAction) => number
    dead: boolean
    mounted: boolean
    creative: boolean
    multiplayer: boolean
  }>,
): Effect.Effect<Readonly<{ sneaking: boolean; flying: boolean }>> => Effect.gen(function* () {
  const flightAllowed = input.creative && !input.multiplayer
  const sneakHeld = !input.multiplayer && !input.dead && !input.mounted && input.held('sneak') > 0
  yield* Ref.set(simState.sneakIntent, sneakHeld)
  yield* Ref.set(simState.flightAllowed, flightAllowed)
  // mc-sim does not run its movement stage for a dead player, so it cannot end the flight itself.
  if (input.dead) yield* Ref.set(simState.flight, createCreativeFlightState())
  const flying = flightAllowed && (yield* Ref.get(simState.flight)).enabled
  return { sneaking: sneakHeld && !flying, flying }
})

/** The host's solidity reading in the shape the block raycast takes. */
export const cellSolidity = <E>(isBlockSolid: (at: Position) => Result.Result<boolean, E>) =>
  (x: number, y: number, z: number): boolean =>
    Result.getOrThrow(isBlockSolid(position(PositionAxis(x), PositionAxis(y), PositionAxis(z))))

export type DropRequest = 'one' | 'stack'

const DROP_KEY = 'KeyQ'

export const dropRequestFromInput = (input: InputSnapshot, allowed: boolean): DropRequest | undefined => {
  if (!allowed || !input.justPressed.has(DROP_KEY)) return undefined
  // A player who bound an action to the drop key keeps that action only.
  if (Object.values(input.bindings).includes(DROP_KEY)) return undefined
  return input.pressed.has('ControlLeft') || input.pressed.has('ControlRight') ? 'stack' : 'one'
}

const THROW_DISTANCE = 2
const THROW_HEIGHT = 0.5
const THROW_WALL_MARGIN = 0.25
/** Java's pickup delay for an item a player threw. */
const THROW_PICKUP_DELAY_TICKS = 40

export type ThrowContext = Readonly<{
  slotIndex: number
  storage: PlayerStorage
  restoreStorage: (storage: PlayerStorage) => Effect.Effect<void>
  pose: Readonly<{ feetPosition: DeathDropSpawn['at']; yawRadians: number }>
  dimension: Dimension
  currentTick: number
  isSolid: (x: number, y: number, z: number) => boolean
  customNames: Map<string, string>
  enchantedItems: Map<string, EnchantedItem>
  droppedItemMetadata: Map<string, DroppedItemMetadata>
  droppedItemMetadataKey: (dimension: Dimension, entityId: string) => string
  spawnDroppedItem: (drop: DeathDropSpawn) => Effect.Effect<Readonly<{ id: unknown }>>
}>

const throwPosition = (context: ThrowContext): DeathDropSpawn['at'] => {
  const { feetPosition, yawRadians } = context.pose
  const height = feetPosition.y + THROW_HEIGHT
  const hit = Result.getOrThrow(targetBlockFromPlayerPose(
    {
      feetPosition: position(feetPosition.x, PositionAxis(height - EYE_LEVEL_OFFSET), feetPosition.z),
      yawRadians,
      pitchRadians: 0,
    },
    THROW_DISTANCE,
    context.isSolid,
  ))
  const distance = Option.match(hit, {
    onNone: () => THROW_DISTANCE,
    onSome: (target) => Math.max(0, target.distance - THROW_WALL_MARGIN),
  })
  return position(
    PositionAxis(feetPosition.x - Math.sin(yawRadians) * distance),
    feetPosition.y,
    PositionAxis(feetPosition.z - Math.cos(yawRadians) * distance),
  )
}

/** Moves the selected item, or its whole stack, from the inventory into the world. */
export const throwSelectedItem = (context: ThrowContext, request: DropRequest): Effect.Effect<boolean> => Effect.gen(function* () {
  const { slotIndex, storage } = context
  const stack = storage.inventory.slots[slotIndex]
  if (stack === undefined) return false
  const count = request === 'stack' ? stack.count : 1
  const drop = slotDropFromPlayerStorage(storage, slotIndex, count, throwPosition(context), {
    customNames: Object.fromEntries(context.customNames),
    enchantedItems: Object.fromEntries(context.enchantedItems),
  })
  if (drop === undefined) return false
  const { customName: _customName, enchantments: _enchantments, ...spawn } = drop
  const entity = yield* context.spawnDroppedItem({ ...spawn, eligibleFromFrame: context.currentTick + THROW_PICKUP_DELAY_TICKS })
  recordDroppedItemMetadata(
    context.droppedItemMetadata,
    context.droppedItemMetadataKey(context.dimension, String(entity.id)),
    drop,
  )
  const slots = [...storage.inventory.slots]
  const durability = [...storage.inventoryDurability]
  if (count === stack.count) {
    slots[slotIndex] = undefined
    durability[slotIndex] = null
    context.customNames.delete(String(slotIndex))
    context.enchantedItems.delete(String(slotIndex))
  } else {
    slots[slotIndex] = { ...stack, count: StackCount(stack.count - count) }
  }
  yield* context.restoreStorage({ ...storage, inventory: { slots }, inventoryDurability: durability })
  return true
})

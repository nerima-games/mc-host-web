import { position, PositionAxis, StackCount, type Position } from '@nerima-games/mc-kernel'
import { createCreativeFlightState } from '@nerima-games/mc-physics'
import type { InputAction, InputSnapshot } from '@nerima-games/mc-render'
import { durabilityForItem, forwardVector, type PlayerPose, type PlayerStorage, type SimFrameState } from '@nerima-games/mc-sim'
import type { Dimension } from '@nerima-games/mc-worldgen'
import type { DroppedItemSpawn } from '@nerima-games/mx-gameplay'
import { Effect, Ref, Result } from 'effect'

import type { DroppedItemMetadata } from '../dropped-item-metadata'
import type { ItemVelocity } from '../dropped-item-owner'
import { THROW_PICKUP_DELAY_TICKS } from '../dropped-item-pickup'
import { dropOfStack, recordDroppedItemMetadata, slotDropFromPlayerStorage, type DeathDropSpawn } from '../player-death'
import type { HeldItem } from '../slot-moves'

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

/** mx-gameplay's own throw: where it leaves the player, its speed along the view, and its lift. */
const THROW_HEIGHT = 1.32
const THROW_SPEED = 6
const THROW_LIFT = 2

export type ThrowSpawnContext = Readonly<{
  pose: PlayerPose
  dimension: Dimension
  currentTick: number
  droppedItemMetadata: Map<string, DroppedItemMetadata>
  droppedItemMetadataKey: (dimension: Dimension, entityId: string) => string
  spawnDroppedItem: (drop: DroppedItemSpawn, velocity: ItemVelocity) => Effect.Effect<Readonly<{ id: unknown }>>
}>

export type ThrowContext = ThrowSpawnContext & Readonly<{
  slotIndex: number
  storage: PlayerStorage
  restoreStorage: (storage: PlayerStorage) => Effect.Effect<void>
  customNames: Map<string, string>
}>

const launchOf = ({ pose }: ThrowSpawnContext): Readonly<{ at: Position; velocity: ItemVelocity }> => {
  const { feetPosition } = pose
  const forward = Result.getOrThrow(forwardVector(pose))
  return {
    at: position(feetPosition.x, PositionAxis(feetPosition.y + THROW_HEIGHT), feetPosition.z),
    velocity: { x: forward.x * THROW_SPEED, y: forward.y * THROW_SPEED + THROW_LIFT, z: forward.z * THROW_SPEED },
  }
}

const spawnThrown = (
  context: ThrowSpawnContext,
  drop: DeathDropSpawn,
  velocity: ItemVelocity,
): Effect.Effect<void> => Effect.gen(function* () {
  const { enchantments: _enchantments, ...spawn } = drop
  const entity = yield* context.spawnDroppedItem(
    { ...spawn, eligibleFromFrame: context.currentTick + THROW_PICKUP_DELAY_TICKS },
    velocity,
  )
  recordDroppedItemMetadata(
    context.droppedItemMetadata,
    context.droppedItemMetadataKey(context.dimension, String(entity.id)),
    drop,
  )
})

/** Puts a stack that already left its slot into the world. */
export const throwHeldItem = (context: ThrowSpawnContext, { stack, name }: HeldItem): Effect.Effect<void> => {
  const { at, velocity } = launchOf(context)
  return spawnThrown(context, dropOfStack(stack, stack.durability ?? durabilityForItem(stack.item), name, at), velocity)
}

/** Moves the selected item, or its whole stack, from the inventory into the world. */
export const throwSelectedItem = (context: ThrowContext, request: DropRequest): Effect.Effect<boolean> => Effect.gen(function* () {
  const { slotIndex, storage } = context
  const stack = storage.inventory.slots[slotIndex]
  if (stack === undefined) return false
  const count = request === 'stack' ? stack.count : 1
  const { at, velocity } = launchOf(context)
  const drop = slotDropFromPlayerStorage(storage, slotIndex, count, at, context.customNames)
  if (drop === undefined) return false
  yield* spawnThrown(context, drop, velocity)
  const slots = [...storage.inventory.slots]
  const durability = [...storage.inventoryDurability]
  if (count === stack.count) {
    slots[slotIndex] = undefined
    durability[slotIndex] = null
    context.customNames.delete(String(slotIndex))
  } else {
    slots[slotIndex] = { ...stack, count: StackCount(stack.count - count) }
  }
  yield* context.restoreStorage({ ...storage, inventory: { slots }, inventoryDurability: durability })
  return true
})

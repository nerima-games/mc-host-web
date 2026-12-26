import { position, PositionAxis, StackCount, type Position } from '@nerima-games/mc-kernel'
import { createCreativeFlightState } from '@nerima-games/mc-physics'
import type { InputAction, InputSnapshot } from '@nerima-games/mc-render'
import { durabilityForItem, targetBlockFromPlayerPose, type PlayerStorage, type SimFrameState } from '@nerima-games/mc-sim'
import { CHUNK_HEIGHT, type Dimension } from '@nerima-games/mc-worldgen'
import { EYE_LEVEL_OFFSET } from '@nerima-games/mx-gameplay'
import { Effect, Option, Ref, Result } from 'effect'

import type { DroppedItemMetadata } from '../dropped-item-metadata'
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

const THROW_DISTANCE = 2
const THROW_HEIGHT = 0.5
const THROW_WALL_MARGIN = 0.25
/** Java's pickup delay for an item a player threw. */
const THROW_PICKUP_DELAY_TICKS = 40

export type ThrowSpawnContext = Readonly<{
  pose: Readonly<{ feetPosition: DeathDropSpawn['at']; yawRadians: number }>
  dimension: Dimension
  currentTick: number
  isSolid: (x: number, y: number, z: number) => boolean
  droppedItemMetadata: Map<string, DroppedItemMetadata>
  droppedItemMetadataKey: (dimension: Dimension, entityId: string) => string
  spawnDroppedItem: (drop: DeathDropSpawn) => Effect.Effect<Readonly<{ id: unknown }>>
}>

export type ThrowContext = ThrowSpawnContext & Readonly<{
  slotIndex: number
  storage: PlayerStorage
  restoreStorage: (storage: PlayerStorage) => Effect.Effect<void>
  customNames: Map<string, string>
}>

/** The top of the first solid cell at or below `fromY` in the column of (x, z). */
const surfaceBelow = (
  isSolid: ThrowContext['isSolid'],
  x: number,
  fromY: number,
  z: number,
): number | undefined => {
  // Cells above the world read as solid, so the search starts inside it.
  for (let y = Math.min(Math.floor(fromY), CHUNK_HEIGHT - 1); y >= 0; y -= 1) {
    if (isSolid(Math.floor(x), y, Math.floor(z))) return y + 1
  }
  return undefined
}

// mx-gameplay never moves a dropped item, so it is placed where it would come to rest.
const throwPosition = (context: ThrowSpawnContext): DeathDropSpawn['at'] => {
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
  const x = PositionAxis(feetPosition.x - Math.sin(yawRadians) * distance)
  const z = PositionAxis(feetPosition.z - Math.cos(yawRadians) * distance)
  const ahead = surfaceBelow(context.isSolid, x, height, z)
  if (ahead !== undefined) return position(x, PositionAxis(ahead), z)
  const own = surfaceBelow(context.isSolid, feetPosition.x, height, feetPosition.z)
  return position(feetPosition.x, own === undefined ? feetPosition.y : PositionAxis(own), feetPosition.z)
}

const spawnThrown = (context: ThrowSpawnContext, drop: DeathDropSpawn): Effect.Effect<void> => Effect.gen(function* () {
  const { customName: _customName, enchantments: _enchantments, ...spawn } = drop
  const entity = yield* context.spawnDroppedItem({ ...spawn, eligibleFromFrame: context.currentTick + THROW_PICKUP_DELAY_TICKS })
  recordDroppedItemMetadata(
    context.droppedItemMetadata,
    context.droppedItemMetadataKey(context.dimension, String(entity.id)),
    drop,
  )
})

/** Puts a stack that already left its slot into the world. */
export const throwHeldItem = (context: ThrowSpawnContext, { stack, name }: HeldItem): Effect.Effect<void> =>
  spawnThrown(context, dropOfStack(stack, stack.durability ?? durabilityForItem(stack.item), name, throwPosition(context)))

/** Moves the selected item, or its whole stack, from the inventory into the world. */
export const throwSelectedItem = (context: ThrowContext, request: DropRequest): Effect.Effect<boolean> => Effect.gen(function* () {
  const { slotIndex, storage } = context
  const stack = storage.inventory.slots[slotIndex]
  if (stack === undefined) return false
  const count = request === 'stack' ? stack.count : 1
  const drop = slotDropFromPlayerStorage(storage, slotIndex, count, throwPosition(context), context.customNames)
  if (drop === undefined) return false
  yield* spawnThrown(context, drop)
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

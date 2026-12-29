import { PositionAxis } from '@nerima-games/mc-kernel'
import type { AABB } from '@nerima-games/mc-physics'
import type { ReplicatedOwnerUnknown, WorldCommitCoordinatorApi } from '@nerima-games/mc-sim'
import { NoiseSeed } from '@nerima-games/mc-worldgen'
import {
  EndDragonOwnerSnapshotSchema,
  GAMEPLAY_END_DRAGON_OWNER_ID,
  endCrystalsForSeed,
  type EndCrystal,
  type EndCrystalRequestResult,
  type GameplayFrameState,
} from '@nerima-games/mx-gameplay'
import { Effect, type Schema } from 'effect'

type Point = Readonly<{ x: number; y: number; z: number }>
type SnapshotReader = Pick<WorldCommitCoordinatorApi, 'snapshot'>
type CrystalRead<Value> = Effect.Effect<Value, Schema.SchemaError | ReplicatedOwnerUnknown>

type EndCrystalDescriptor = Readonly<{
  id: string
  kind: 'end_crystal'
  category: 'hostile'
  feetPosition: Point
}>

const HALF_WIDTH = 1
const HEIGHT = 2

const endCrystals = (coordinator: SnapshotReader): CrystalRead<ReadonlyArray<EndCrystal>> => Effect.map(
  coordinator.snapshot(GAMEPLAY_END_DRAGON_OWNER_ID, EndDragonOwnerSnapshotSchema),
  ({ state }) => state.crystals,
)

export const standingEndCrystals = (coordinator: SnapshotReader): CrystalRead<ReadonlyArray<EndCrystal>> =>
  Effect.map(endCrystals(coordinator), (crystals) => crystals.filter(({ destroyed }) => !destroyed))

export const destroyedEndCrystalIds = (coordinator: SnapshotReader): CrystalRead<ReadonlyArray<string>> =>
  Effect.map(endCrystals(coordinator), (crystals) => crystals.filter(({ destroyed }) => destroyed).map(({ id }) => String(id)))

export const endCrystalRenderDescriptors = (
  coordinator: SnapshotReader,
  dimension: string,
): CrystalRead<ReadonlyArray<EndCrystalDescriptor>> => dimension === 'end'
  ? Effect.map(standingEndCrystals(coordinator), (crystals) => crystals.map(({ id, position }) => ({
      id: String(id),
      kind: 'end_crystal' as const,
      category: 'hostile' as const,
      feetPosition: { x: position.x, y: position.y, z: position.z },
    })))
  : Effect.succeed([])

/**
 * Stands the crystals of the world's spikes and removes the ones the save lists as destroyed.
 * It must run before the encounter learns where the dragon is: until then no crystal is linked
 * to the dragon, so removing one neither hurts it nor reports an event.
 */
export const placeEndCrystals = (
  encounter: Pick<GameplayFrameState['enderDragonEncounter'], 'registerEndCrystals' | 'destroyEndCrystal'>,
  seed: number,
  destroyedIds: ReadonlyArray<string>,
): Effect.Effect<EndCrystalRequestResult> =>
  Effect.gen(function* () {
    const registered = yield* encounter.registerEndCrystals(endCrystalsForSeed(NoiseSeed(seed)))
    if (registered._tag === 'Rejected') return registered
    for (const id of destroyedIds) {
      const destroyed = yield* encounter.destroyEndCrystal(id)
      // `invalid` names a spike this seed no longer has.
      if (destroyed._tag === 'Rejected' && destroyed.reason === 'unavailable') return destroyed
    }
    return registered
  })

export const endCrystalBounds = ({ position }: Pick<EndCrystal, 'position'>): AABB => ({
  minX: PositionAxis(position.x - HALF_WIDTH),
  minY: PositionAxis(position.y),
  minZ: PositionAxis(position.z - HALF_WIDTH),
  maxX: PositionAxis(position.x + HALF_WIDTH),
  maxY: PositionAxis(position.y + HEIGHT),
  maxZ: PositionAxis(position.z + HALF_WIDTH),
})

export const distanceToBounds = (origin: Point, direction: Point, bounds: AABB): number | undefined => {
  let entry = 0
  let exit = Number.POSITIVE_INFINITY
  const slabs = [
    [origin.x, direction.x, bounds.minX, bounds.maxX],
    [origin.y, direction.y, bounds.minY, bounds.maxY],
    [origin.z, direction.z, bounds.minZ, bounds.maxZ],
  ] as const
  for (const [start, step, min, max] of slabs) {
    if (step === 0) {
      if (start < min || start > max) return undefined
      continue
    }
    const first = (min - start) / step
    const second = (max - start) / step
    entry = Math.max(entry, Math.min(first, second))
    exit = Math.min(exit, Math.max(first, second))
  }
  return entry <= exit ? entry : undefined
}

/** The nearest crystal the ray meets within `reach`. `direction` is a unit vector. */
export const endCrystalOnRay = (
  crystals: ReadonlyArray<EndCrystal>,
  origin: Point,
  direction: Point,
  reach: number,
): Readonly<{ crystal: EndCrystal; distance: number }> | undefined => {
  let nearest: Readonly<{ crystal: EndCrystal; distance: number }> | undefined
  for (const crystal of crystals) {
    const distance = distanceToBounds(origin, direction, endCrystalBounds(crystal))
    if (distance === undefined || distance > reach) continue
    if (nearest === undefined || distance < nearest.distance) nearest = { crystal, distance }
  }
  return nearest
}

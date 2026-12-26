import {
  TNT_REPLICATED_OWNER_ID,
  TntServiceSnapshotSchema,
  type ReplicatedOwnerUnknown,
  type WorldCommitCoordinatorApi,
} from '@nerima-games/mc-sim'
import { Effect, type Schema } from 'effect'

type LitTntDescriptor = Readonly<{
  id: string
  kind: 'tnt'
  category: 'hostile'
  feetPosition: Readonly<{ x: number; y: number; z: number }>
}>

const HALF_BLOCK = 0.5

/** The TNT that is lit and has not gone off yet, for drawing. The owner records its centre. */
export const litTntRenderDescriptors = (
  coordinator: Pick<WorldCommitCoordinatorApi, 'snapshot'>,
  dimension: string,
): Effect.Effect<ReadonlyArray<LitTntDescriptor>, Schema.SchemaError | ReplicatedOwnerUnknown> => Effect.map(
  coordinator.snapshot(TNT_REPLICATED_OWNER_ID, TntServiceSnapshotSchema),
  ({ state }) => state.tnts.flatMap((tnt) => tnt.dimension !== dimension || tnt.state.kind !== 'primed' ? [] : [{
    id: `lit-tnt:${String(tnt.id)}`,
    kind: 'tnt' as const,
    category: 'hostile' as const,
    feetPosition: { x: tnt.center.x, y: tnt.center.y - HALF_BLOCK, z: tnt.center.z },
  }]),
)

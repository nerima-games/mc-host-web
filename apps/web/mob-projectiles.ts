import {
  PROJECTILE_REPLICATED_OWNER_ID,
  ProjectileServiceSnapshotSchema,
  type ReplicatedOwnerUnknown,
  type WorldCommitCoordinatorApi,
} from '@nerima-games/mc-sim'
import { Effect, type Schema } from 'effect'

type MobProjectileVisual = Readonly<{ kind: string; itemId?: 'fire_charge' | 'potion_of_poison' | 'shulker_shell' }>

type MobProjectileDescriptor = MobProjectileVisual & Readonly<{
  id: string
  category: 'item'
  feetPosition: Readonly<{ x: number; y: number; z: number }>
  facingRadians: number
}>

// The third segment of an mx-gameplay mob projectile id names what was fired.
const VISUALS: Readonly<Record<string, MobProjectileVisual>> = {
  arrow: { kind: 'arrow' },
  fireball: { kind: 'fire_charge', itemId: 'fire_charge' },
  'ghast-fireball': { kind: 'fire_charge', itemId: 'fire_charge' },
  potion: { kind: 'potion_of_poison', itemId: 'potion_of_poison' },
  'shulker-bullet': { kind: 'shulker_shell', itemId: 'shulker_shell' },
  'shulker-bullet-guided': { kind: 'shulker_shell', itemId: 'shulker_shell' },
}

/**
 * The mob projectiles mx-gameplay owns, for drawing. The player's own arrows are
 * not among them: `projectile-runtime.ts` holds and draws those.
 */
export const mobProjectileRenderDescriptors = (
  coordinator: Pick<WorldCommitCoordinatorApi, 'snapshot'>,
  dimension: string,
): Effect.Effect<ReadonlyArray<MobProjectileDescriptor>, Schema.SchemaError | ReplicatedOwnerUnknown> => Effect.map(
  coordinator.snapshot(PROJECTILE_REPLICATED_OWNER_ID, ProjectileServiceSnapshotSchema),
  ({ state }) => state.projectiles.flatMap((record) => {
    const [namespace, group, type] = String(record.id).split(':')
    const visual = VISUALS[type ?? '']
    if (namespace !== 'mx-gameplay' || group !== 'mob' || visual === undefined) return []
    if (record.dimension !== dimension || record.projectile.state !== 'flying') return []
    return [{
      id: `projectile:${String(record.id)}`,
      ...visual,
      category: 'item' as const,
      feetPosition: record.projectile.position,
      facingRadians: Math.atan2(-record.projectile.velocity.x, -record.projectile.velocity.z),
    }]
  }),
)

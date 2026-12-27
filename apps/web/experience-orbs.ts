import {
  ExperienceOrbOwnerSnapshotSchema,
  GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID,
  type ExperienceOrbOwnerSnapshot,
} from '@nerima-games/mx-gameplay'
import type { Position } from '@nerima-games/mc-kernel'
import type { ReplicatedOwnerUnknown, WorldCommitCoordinatorApi } from '@nerima-games/mc-sim'
import { Effect, type Schema } from 'effect'

type Point = Readonly<{ x: number; y: number; z: number }>
type Casualty = Readonly<{ source: string; at: Position }>
type ExperienceOrbs = ExperienceOrbOwnerSnapshot['orbs']

type ExperienceOrbDescriptor = Readonly<{
  id: string
  kind: 'experience_orb'
  category: 'item'
  feetPosition: Point
}>

/** What the previous frame left behind, so one death sounds once however it is reported. */
export type MobDeathMemory = Readonly<{
  orbIds: ReadonlySet<string>
  sounded: ReadonlySet<string>
}>

export const INITIAL_MOB_DEATH_MEMORY: MobDeathMemory = { orbIds: new Set(), sounded: new Set() }

export const experienceOrbs = (
  coordinator: Pick<WorldCommitCoordinatorApi, 'snapshot'>,
): Effect.Effect<ExperienceOrbs, Schema.SchemaError | ReplicatedOwnerUnknown> => Effect.map(
  coordinator.snapshot(GAMEPLAY_EXPERIENCE_ORBS_OWNER_ID, ExperienceOrbOwnerSnapshotSchema),
  ({ state }) => state.orbs,
)

/** The experience orbs mx-gameplay owns, for drawing. */
export const experienceOrbRenderDescriptors = (
  coordinator: Pick<WorldCommitCoordinatorApi, 'snapshot'>,
  dimension: string,
): Effect.Effect<ReadonlyArray<ExperienceOrbDescriptor>, Schema.SchemaError | ReplicatedOwnerUnknown> => Effect.map(
  experienceOrbs(coordinator),
  (orbs) => orbs.flatMap(({ id, position }) => position === undefined || position.dimension !== dimension ? [] : [{
    id: String(id),
    kind: 'experience_orb' as const,
    category: 'item' as const,
    feetPosition: { x: position.x, y: position.y, z: position.z },
  }]),
)

// An mx-gameplay orb id names the mob that left it, then the tick and two indices.
const ORB_ID = /^mx-gameplay:experience-orb\/(.+)\/\d+\/\d+\/\d+$/

/**
 * The deaths to sound this frame. mx-gameplay turns queued experience into orbs
 * inside the mob stage, so a mob that drops no item is reported by its orb alone.
 * An orb whose source still lives is a newborn animal's, not a casualty's.
 */
export const observeMobDeaths = (memory: MobDeathMemory, frame: Readonly<{
  drops: ReadonlyArray<Casualty>
  queuedExperience: ReadonlyArray<Casualty>
  orbs: ExperienceOrbs
  isAlive: (source: string) => boolean
}>): Readonly<{ deaths: ReadonlyArray<Casualty>; memory: MobDeathMemory }> => {
  const fromOrbs = frame.orbs.flatMap(({ id, position }): ReadonlyArray<Casualty> => {
    const source = ORB_ID.exec(String(id))?.[1]
    if (source === undefined || position === undefined) return []
    if (memory.orbIds.has(String(id)) || frame.isAlive(source)) return []
    return [{ source, at: position }]
  })
  return {
    deaths: [...frame.drops, ...frame.queuedExperience, ...fromOrbs]
      .filter(({ source }) => !memory.sounded.has(source)),
    memory: {
      orbIds: new Set(frame.orbs.map(({ id }) => String(id))),
      sounded: new Set(frame.queuedExperience.map(({ source }) => source)),
    },
  }
}

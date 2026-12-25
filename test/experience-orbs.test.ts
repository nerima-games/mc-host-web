import { assert, describe, it } from '@effect/vitest'
import { EntityId, EntityKind, position, PositionAxis } from '@nerima-games/mc-kernel'
import { ExperienceOrbVitalsOwnerSnapshotSchema, GAMEPLAY_VITALS_OWNER_ID } from '@nerima-games/mx-gameplay'
import { Effect, Ref } from 'effect'
import { experienceOrbRenderDescriptors } from '../apps/web/experience-orbs'
import { FLOOR_Y, makeArena, PLAYER_Z } from './helpers/gameplay-arena'

const MAX_TICKS = 400

describe('experience orbs through the host wiring', () => {
  it.effect('draws the orbs a casualty leaves, then awards them as the player absorbs them', () => Effect.gen(function* () {
    const arena = yield* makeArena('cow', 12)
    const drawn = experienceOrbRenderDescriptors(arena.coordinator, 'overworld')
    const vitals = Effect.map(
      arena.coordinator.snapshot(GAMEPLAY_VITALS_OWNER_ID, ExperienceOrbVitalsOwnerSnapshotSchema),
      ({ state }) => state.vitals,
    )
    yield* Ref.set(arena.gameplayState.mobExperience, [{
      source: EntityId('zombie-9'),
      kind: EntityKind('zombie'),
      at: position(PositionAxis(8.5), PositionAxis(FLOOR_Y + 1), PositionAxis(PLAYER_Z + 5)),
      amount: 5,
    }])

    yield* arena.tick
    const spawned = yield* drawn
    assert.isNotEmpty(spawned)
    assert.isTrue(spawned.every(({ kind }) => kind === 'experience_orb'))
    assert.isEmpty(yield* experienceOrbRenderDescriptors(arena.coordinator, 'nether'))
    assert.strictEqual((yield* vitals).experienceProgress, 0)

    for (let tick = 0; tick < MAX_TICKS && (yield* drawn).length > 0; tick += 1) yield* arena.tick
    assert.isEmpty(yield* drawn)
    const after = yield* vitals
    assert.strictEqual(after.experienceLevel, 0)
    // The first level takes seven points.
    assert.closeTo(after.experienceProgress, 5 / 7, 1e-9)
  }))
})

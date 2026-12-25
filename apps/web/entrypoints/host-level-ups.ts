import { DomainEventSchema } from '@nerima-games/mc-kernel'
import type { DomainEventBusApi } from '@nerima-games/mc-sim'
import { Effect, Schema } from 'effect'

const MILESTONE_LEVELS = 5

const decodeEvent = Schema.decodeUnknownSync(DomainEventSchema)

export type HostLevelUps = {
  /**
   * Publishes at most one `LevelUp` for the levels gained since the last observation, whatever paid the experience:
   * the highest multiple of five passed, or else the level reached.
   * The first observation only sets the level to compare with.
   */
  readonly observe: (level: number) => Effect.Effect<void>
}

export const createHostLevelUps = (deps: Readonly<{
  eventBus: DomainEventBusApi
  position: Effect.Effect<Readonly<{ dimension: string; x: number; y: number; z: number }>, unknown>
  ticksTotal: () => number
}>): HostLevelUps => {
  let previous: number | undefined
  return {
    observe: (level) => Effect.gen(function* () {
      const from = previous ?? level
      previous = level
      if (level <= from) return
      const milestone = level - level % MILESTONE_LEVELS
      const position = yield* deps.position
      yield* deps.eventBus.publish(decodeEvent({
        _tag: 'LevelUp',
        tick: deps.ticksTotal(),
        entity: 'player',
        position,
        level: milestone > from ? milestone : level,
      }))
    }).pipe(Effect.orDie),
  }
}

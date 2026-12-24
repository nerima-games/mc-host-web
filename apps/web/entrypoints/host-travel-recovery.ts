import { Cause, Effect, Exit, Option } from 'effect'

/**
 * Runs one dimension travel. A typed failure puts the player back through
 * `restore`, reports it and yields `none`, so the frame goes on. A defect, an
 * interrupt or a failed restore fails as before, the travel's cause first.
 */
export const recoverTravel = <A, E, R, RestoreError>(
  travel: Effect.Effect<A, E, R>,
  restore: Effect.Effect<void, RestoreError>,
  report: () => void,
): Effect.Effect<Option.Option<A>, E | RestoreError, R> =>
  Effect.uninterruptibleMask((interruptible) =>
    interruptible(travel).pipe(
      Effect.map(Option.some),
      Effect.catchCause((cause) => Effect.gen(function* () {
        const restored = yield* Effect.exit(restore)
        if (Exit.isFailure(restored)) return yield* Effect.failCause(Cause.combine(cause, restored.cause))
        if (!cause.reasons.every(Cause.isFailReason)) return yield* Effect.failCause(cause)
        console.warn('[mc-compose] travel failed', Cause.pretty(cause))
        report()
        return Option.none<A>()
      })),
    ),
  )

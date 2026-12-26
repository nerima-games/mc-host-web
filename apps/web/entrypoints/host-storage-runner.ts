import { Effect } from 'effect'

import { storageScheduler } from '../storage-scheduler'

export const runStorage = <A, E>(effect: Effect.Effect<A, E, never>): Promise<A> =>
  Effect.runPromise(effect, { scheduler: storageScheduler })

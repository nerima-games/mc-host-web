import type { FrameBoundary } from '../frame-boundary-queue'
import { composeGame, EMPTY_MODULE_LAYER } from '@nerima-games/mc-compose'
import { Cause, Effect } from 'effect'
import type { HostBootFailure } from './host-boot'
import type { installPlayerQaSurface } from '../player-session-runtime'

type MakeQaBridge = Parameters<typeof installPlayerQaSurface>[0]['makeQaBridge']

const trace = (event: string): void => {
  if ((globalThis as typeof globalThis & { __transitionTrace?: boolean }).__transitionTrace === true) console.info('[transition-qa]', event)
}

// QA-only host namespaces join the composed modules with no layers and no
// stages, so composeGame checks them against the module namespaces without
// registering or running anything again.
export const createHostQaBridge = (
  modules: Parameters<typeof composeGame>[0],
  namespaces: Parameters<MakeQaBridge>[0],
): ReturnType<MakeQaBridge> => Effect.runSync(Effect.result(Effect.map(
  composeGame([
    ...modules,
    ...namespaces.map((qa) => ({
      name: `@nerima-games/mc-host-web/qa:${qa.name}`,
      layers: EMPTY_MODULE_LAYER,
      frameStages: [],
      qa,
    })),
  ]),
  ({ qaBridge, qaNamespaces }) => ({ qaBridge, qaNamespaces }),
)))

export const createHostQaTeardown = (): {
  readonly register: (dispose: () => void) => void
  readonly dispose: () => void
} => {
  // `installPlayerQaSurface` registers the dispatch teardown synchronously.
  // Draining the list makes every later call a no-op.
  const teardowns: Array<() => void> = []
  return {
    register: (dispose) => { teardowns.push(dispose) },
    dispose: () => { for (const dispose of teardowns.splice(0)) dispose() },
  }
}

export const createHostQaFrameBoundary = (frameBoundary: FrameBoundary<never>, failBoot: HostBootFailure, stopPreview: () => void): {
  readonly atFrameBoundary: <A>(run: () => A) => Promise<A>
  readonly atFrameBoundaryEffect: FrameBoundary<never>['atFrameBoundary']
} => {
  const requestDrain = (): void => {
    Effect.runFork(frameBoundary.drainOutsideFrame.pipe(Effect.catchCause((cause) => Effect.sync(() => {
      failBoot('a queued world write defected', Cause.squash(cause))
      stopPreview()
    }))))
  }
  // Completion means queued work plus one timer task, not arrival at a frame.
  const atFrameBoundaryEffect: FrameBoundary<never>['atFrameBoundary'] = (work) =>
    frameBoundary.atFrameBoundary(Effect.andThen(Effect.sync(() => trace('work start')), work).pipe(
      Effect.ensuring(Effect.sync(() => trace('work end'))),
    ), requestDrain).pipe(
      Effect.ensuring(Effect.callback<void>((resume) => { trace('timer start'); setTimeout(() => { trace('timer end'); resume(Effect.void) }, 0) })),
    )
  return {
    atFrameBoundary: (run) => Effect.runPromise(atFrameBoundaryEffect(Effect.try({ try: run, catch: (error) => error }))),
    atFrameBoundaryEffect,
  }
}

import type { FrameBoundary } from '../frame-boundary-queue'
import { composeGame, EMPTY_MODULE_LAYER } from '@nerima-games/mc-compose'
import { Cause, Effect } from 'effect'
import type { HostBootFailure } from './host-boot'
import type { installPlayerQaSurface } from '../player-session-runtime'

type MakeQaBridge = Parameters<typeof installPlayerQaSurface>[0]['makeQaBridge']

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

export const createHostQaTeardown = (replaced?: { readonly stateChangingQaCommands: number }): {
  readonly register: (dispose: () => void) => void
  readonly dispose: () => void
  /** The `lifecycle` fields the QA surface needs from its predecessor and its teardown. */
  readonly lifecycle: {
    readonly registerQaTeardown: (dispose: () => void) => void
    readonly initialStateChangingQaCommands: number | undefined
  }
} => {
  // `installPlayerQaSurface` registers the dispatch teardown synchronously.
  // Draining the list makes every later call a no-op.
  const teardowns: Array<() => void> = []
  const register = (dispose: () => void): void => { teardowns.push(dispose) }
  return {
    register,
    dispose: () => { for (const dispose of teardowns.splice(0)) dispose() },
    // `replaced` is the boot-time transport the session surface takes over from.
    lifecycle: {
      registerQaTeardown: register,
      get initialStateChangingQaCommands() { return replaced?.stateChangingQaCommands },
    },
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
    frameBoundary.atFrameBoundary(work, requestDrain).pipe(
      Effect.ensuring(Effect.callback<void>((resume) => { setTimeout(() => resume(Effect.void), 0) })),
    )
  return {
    atFrameBoundary: (run) => Effect.runPromise(atFrameBoundaryEffect(Effect.try({ try: run, catch: (error) => error }))),
    atFrameBoundaryEffect,
  }
}

import type { HostBootFailure } from './host-boot'
import { DeltaTimeSecs } from '@nerima-games/mc-kernel'
import { Cause, Effect, Exit, Result, Scope } from 'effect'
import { makeBrowserPreview } from '../browser-preview.js'
import { BrowserClockLayer } from '../clock'
import { createMutableState, type MutableState } from '../mutable-state'
import type { FrameBoundary } from '../frame-boundary-queue'
import type { MultiplayerConnectionResult } from '../multiplayer-client'

type MultiplayerStages = Extract<MultiplayerConnectionResult, { readonly status: 'started' }>

type HostPreviewContext = {
  readonly container: HTMLElement
  readonly canvas: HTMLCanvasElement
  readonly frameBoundary: FrameBoundary<never>
  readonly inbound: MultiplayerStages['multiplayerInboundStage']
  readonly outbound: MultiplayerStages['multiplayerOutboundStage']
  readonly drainMultiplayerInbound: () => Effect.Effect<void>
  readonly drainCraftingInbound: () => void
  readonly drainAnvilInbound: () => void
  readonly drainEnchantingInbound: () => void
  readonly drainPlayerDamageInbound: () => void
  readonly syncRenderedEntities: () => Effect.Effect<void, unknown>
  readonly enqueueMultiplayerPlayerMove: (now: number) => void
  readonly failBoot: HostBootFailure
  readonly stopPreview: () => void
  readonly bootOwnsGameplayScope: MutableState<boolean>
  readonly gameplayScope: Effect.Success<ReturnType<typeof Scope.make>>
  readonly releaseWorld: () => Promise<void>
  readonly disposeDebugOverlay: () => void
  readonly disposeQaSurface: () => void
  readonly tick: Effect.Effect<void, unknown>
  readonly requestBackgroundFlush: () => void
  readonly disposeMultiplayer: () => void
  readonly disposeRuntime: () => void
}

// The preview only logs a failed frame before it stops the loop, which would
// leave a frozen game with no screen. An interrupt is the preview stopping.
export const reportFrameFailure = <A, E>(frame: Effect.Effect<A, E>, failBoot: HostBootFailure): Effect.Effect<A, E> =>
  frame.pipe(Effect.tapCause((cause) => Effect.sync(() => {
    if (!Cause.hasInterruptsOnly(cause)) failBoot('a frame failed', Cause.squash(cause))
  })))

export const startHostPreview = async (context: HostPreviewContext): Promise<{ readonly stop: () => Promise<void>; readonly finishFrame: () => void }> => {
  const preview = Effect.runSync(makeBrowserPreview({
    container: context.container,
    canvas: context.canvas,
    startRuntime: (surface) => Effect.sync(() => {
      // A hidden tab runs no frames, so this pump drains the frame-boundary
      // queue itself, under the frame lock, after queueing its own network work.
      const hiddenNetworkPump = window.setInterval(() => {
        if (document.visibilityState !== 'hidden' || context.frameBoundary.isClosed()) return
        const { inbound, outbound } = context
        if (inbound !== undefined && outbound !== undefined) {
          context.frameBoundary.enqueue(Effect.gen(function* () {
            yield* inbound.run(DeltaTimeSecs(0)).pipe(Effect.provide(BrowserClockLayer))
            yield* context.drainMultiplayerInbound()
            context.drainCraftingInbound()
            context.drainAnvilInbound()
            context.drainEnchantingInbound()
            context.drainPlayerDamageInbound()
            // The hidden-tab pump runs outside the frame runner, so a failed entity
            // sync is reported here like a failed screenshot capture.
            const synced = yield* Effect.result(context.syncRenderedEntities())
            if (Result.isFailure(synced)) console.error('[mc-compose] hidden-tab entity sync failed', synced.failure)
            context.enqueueMultiplayerPlayerMove(performance.now() / 1_000)
            yield* outbound.run(DeltaTimeSecs(0)).pipe(Effect.provide(BrowserClockLayer))
          }))
        }
        Effect.runFork(context.frameBoundary.drainOutsideFrame.pipe(Effect.catchCause((cause) => Effect.sync(() => {
          // The same outcome as a failed frame: report it and stop the loop.
          context.failBoot('a queued world write defected', Cause.squash(cause))
          context.stopPreview()
        }))))
      }, 100)
      Effect.runSync(Scope.addFinalizer(context.gameplayScope, Effect.sync(context.disposeQaSurface)))
      Effect.runSync(Scope.addFinalizer(context.gameplayScope, Effect.sync(context.disposeDebugOverlay)))
      Effect.runSync(Scope.addFinalizer(context.gameplayScope, Effect.sync(() => window.clearInterval(hiddenNetworkPump))))
      surface.onCleanup(async () => {
        // Preview cleanup runs after the active frame and runtime have stopped.
        context.bootOwnsGameplayScope.set(false)
        try {
          await Effect.runPromise(Scope.close(context.gameplayScope, Exit.void))
        } finally {
          document.body.setAttribute('data-mc-compose-boot', 'stopped')
          await context.releaseWorld()
        }
      })
      return {
        frame: () => reportFrameFailure(context.tick, context.failBoot),
        stop: Effect.sync(() => {
          context.frameBoundary.close()
          window.clearInterval(hiddenNetworkPump)
          context.requestBackgroundFlush()
          context.disposeMultiplayer()
          context.disposeRuntime()
        }),
      }
    }),
  }))
  const previewHandle = await Effect.runPromise(preview.start)
  return {
    stop: () => { context.frameBoundary.close(); return Effect.runPromise(previewHandle.stop) },
    finishFrame: previewHandle.finishFrame,
  }
}

export const closeHostGameplayScope = (
  scope: Effect.Success<ReturnType<typeof Scope.make>>,
): Promise<void> => Effect.runPromise(Scope.close(scope, Exit.void))

export const createHostScopeOwner = (
  scope: Effect.Success<ReturnType<typeof Scope.make>>,
): {
  readonly owned: MutableState<boolean>
  readonly relinquish: () => void
  readonly closeIfOwned: () => Promise<void> | undefined
} => {
  const owned = createMutableState(true)
  return {
    owned,
    relinquish: () => { owned.set(false) },
    closeIfOwned: () => owned.get() ? closeHostGameplayScope(scope) : undefined,
  }
}

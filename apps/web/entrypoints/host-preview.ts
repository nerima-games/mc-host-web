import { DeltaTimeSecs } from '@nerima-games/mc-kernel'
import { Cause, Effect, Exit, Result, Scope } from 'effect'
import { makeBrowserPreview } from '../browser-preview.js'
import { BrowserClockLayer } from '../clock'
import type { MutableState } from '../tick/h5a-context'
import type { FrameBoundary } from '../frame-boundary-queue'
import type { MultiplayerConnectionResult } from '../multiplayer-client'

type MultiplayerStages = Extract<MultiplayerConnectionResult, { readonly status: 'started' }>

type HostPreviewContext = {
  readonly container: HTMLElement
  readonly canvas: HTMLCanvasElement
  readonly frameBoundary: FrameBoundary<never>
  readonly inbound: MultiplayerStages['multiplayerInboundStage']
  readonly outbound: MultiplayerStages['multiplayerOutboundStage']
  readonly drainMultiplayerInbound: () => void
  readonly drainCraftingInbound: () => void
  readonly drainBrewingInbound: () => void
  readonly drainAnvilInbound: () => void
  readonly drainEnchantingInbound: () => void
  readonly drainPlayerDamageInbound: () => void
  readonly syncRenderedEntities: () => Effect.Effect<void, unknown>
  readonly enqueueMultiplayerPlayerMove: (now: number) => void
  readonly failBoot: (reason: string, detail?: unknown) => void
  readonly stopPreview: () => void
  readonly bootOwnsGameplayScope: MutableState<boolean>
  readonly gameplayScope: Effect.Success<ReturnType<typeof Scope.make>>
  readonly screenshots: { readonly removeKeyListener: () => void }
  readonly unbindDebugOverlayKey: () => void
  readonly debugOverlay: { readonly dispose: () => void }
  readonly debugMount: HTMLElement
  readonly disposeQaSurface: () => void
  readonly tick: Effect.Effect<void, unknown>
  readonly requestBackgroundFlush: () => void
  readonly disposeMultiplayer: () => void
  readonly disposeRuntime: () => void
}

export const startHostPreview = async (context: HostPreviewContext): Promise<() => Promise<void>> => {
  const preview = Effect.runSync(makeBrowserPreview({
    container: context.container,
    canvas: context.canvas,
    startRuntime: (surface) => Effect.sync(() => {
      // A hidden tab runs no frames, so this pump drains the frame-boundary
      // queue itself, under the frame lock, after queueing its own network work.
      const hiddenNetworkPump = window.setInterval(() => {
        if (document.visibilityState !== 'hidden') return
        const { inbound, outbound } = context
        if (inbound !== undefined && outbound !== undefined) {
          context.frameBoundary.enqueue(Effect.gen(function* () {
            yield* inbound.run(DeltaTimeSecs(0)).pipe(Effect.provide(BrowserClockLayer))
            context.drainMultiplayerInbound()
            context.drainCraftingInbound()
            context.drainBrewingInbound()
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
      surface.onCleanup(() => {
        // Preview cleanup runs after the active frame and runtime have stopped.
        context.bootOwnsGameplayScope.set(false)
        Effect.runSync(Scope.close(context.gameplayScope, Exit.void))
        window.clearInterval(hiddenNetworkPump)
        context.screenshots.removeKeyListener()
        context.unbindDebugOverlayKey()
        context.debugOverlay.dispose()
        context.debugMount.remove()
        context.disposeQaSurface()
        document.body.setAttribute('data-mc-compose-boot', 'stopped')
      })
      return {
        frame: () => context.tick,
        stop: Effect.sync(() => {
          context.requestBackgroundFlush()
          context.disposeMultiplayer()
          context.disposeRuntime()
        }),
      }
    }),
  }))
  const previewHandle = await Effect.runPromise(preview.start)
  return () => Effect.runPromise(previewHandle.stop)
}

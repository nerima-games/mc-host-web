import type { HostBootFailure } from './host-boot'
import type { StageTimings } from './host-frame-metrics'
import { TRAVEL_CHUNKS_PER_FRAME } from './host-session-overlays'
import { DeltaTimeSecs, type MonotonicTimeSecs } from '@nerima-games/mc-kernel'
import type { InputServiceApi } from '@nerima-games/mc-render'
import { Cause, Effect, Exit, Option, Result } from 'effect'
import { recoverTravel } from './host-travel-recovery'
import { collectStages, composeGame, STANDARD_STAGE_SKELETON } from '@nerima-games/mc-compose'
import { emptyFpsCounter, type FpsCounter } from '@nerima-games/mx-ui'

import { BrowserClockLayer } from '../clock'
import { registerHostModules, splitStages, type HostGameModule, type HostModulesDeps } from '../host-modules'
import { makeFrameBoundary, type FrameBoundary } from '../frame-boundary-queue'
import { caveAmbienceInterval, runCaveAmbience } from '../tick/cave-ambience'
import { applyFrameLook, runTickFrameInput } from '../tick/frame-input'
import type { FixedStepFrameLoop } from '../tick/fixed-step-frame'
import type { H5aTickContext } from '../tick/h5a-context'
import { createMutableState, type MutableState } from '../mutable-state'
import type { H5bPostFrameContext } from '../tick/h5b-context'
import type { H5cTickContext } from '../tick/h5c-context'
import { runHostFrame } from '../tick/host-frame'
import { runTickPlayerMovement } from '../tick/player-movement'
import { runTickPostFrame } from '../tick/post-frame'
import { runFramePresentation, runTickPostFrameGameplay } from '../tick/post-frame-gameplay'
import { applyWeatherEvents, submitWeatherInput, type LightningStrike } from '../tick/weather-input'
import { updateHostMusic, type HostMusicFrameContext } from './host-audio'
import { recordPressurePlateSample } from '../pressure-plate-observation'
import type { MusicFrameResult } from '../music-runtime'
import type { MultiplayerConnectionResult } from '../multiplayer-client'

export const createHostFrameBoundary = (): {
  readonly frameBoundary: FrameBoundary<never>
  readonly deferToFrameBoundary: (work: () => void) => void
} => {
  const frameBoundary = Effect.runSync(makeFrameBoundary<never>())
  return { frameBoundary, deferToFrameBoundary: (work) => { frameBoundary.enqueue(Effect.sync(work)) } }
}

export const composeHostStages = async (
  deps: HostModulesDeps,
  failBoot: HostBootFailure,
): Promise<{
  readonly game: Effect.Success<ReturnType<typeof composeGame<ReadonlyArray<HostGameModule>>>>
  readonly stages: Result.Result.Success<ReturnType<typeof splitStages>>
} | undefined> => {
  const composed = await Effect.runPromiseExit(Effect.flatMap(registerHostModules(deps), composeGame))
  if (Exit.isFailure(composed)) {
    failBoot('module registration or composeGame failed', Cause.squash(composed.cause))
    return undefined
  }
  const game = composed.value
  const stages = splitStages(collectStages(game.modules), game.plan.order, STANDARD_STAGE_SKELETON)
  if (Result.isFailure(stages)) {
    failBoot('the composed stages could not be split into tick and frame stages', stages.failure)
    return undefined
  }
  return { game, stages: stages.success }
}

type HostFrameContext = {
  readonly frameBoundary: FrameBoundary<never>
  readonly readNow: () => MonotonicTimeSecs
  /** Drawn while paused too: a lost connection does not wait for resume. */
  readonly renderNetwork: (nowSecs: number) => void
  readonly isFrozen?: (() => boolean) | undefined
  readonly freezeTravel?: ((destination: 'overworld' | 'nether' | 'end') => boolean) | undefined
  readonly beginStageTimings: () => void
  readonly timings: Pick<StageTimings, 'timed'>
  readonly renderLoading: (now: MonotonicTimeSecs) => void
  readonly renderSaveIndicator: (now: MonotonicTimeSecs) => void
  readonly pollGamepad: Effect.Effect<unknown, unknown>
  readonly input: InputServiceApi
  readonly fixedStep: FixedStepFrameLoop
  readonly previousFrameSecs: MutableState<MonotonicTimeSecs | undefined>
  readonly ticksTotal: MutableState<number>
  readonly processedFrames: MutableState<number>
  readonly appliedMovement: MutableState<{ readonly x: number; readonly y: number }>
  readonly firstFrameSecs: number
  readonly clampDelta: (raw: number) => DeltaTimeSecs
  readonly markSessionDirty: (change?: 'continuous') => void
  readonly paused: () => boolean
  readonly h5a: H5aTickContext
  readonly multiplayerInboundStage: Extract<MultiplayerConnectionResult, { readonly status: 'started' }>['multiplayerInboundStage']
  readonly h5b: H5bPostFrameContext
  readonly h5c: H5cTickContext
  readonly showLightning: (strike: LightningStrike) => void
  readonly runFrameStages: (delta: DeltaTimeSecs) => Effect.Effect<unknown, unknown>
  readonly updateHeldToolInput: (frame: ReturnType<typeof runTickFrameInput>) => Effect.Effect<void>
  readonly drainChunkRenderFaults: () => Effect.Effect<void, unknown>
  readonly updateDebugOverlay: Parameters<typeof runFramePresentation>[0]['updateDebugOverlay']
  readonly failBoot: HostBootFailure
  readonly caveAmbienceRemainingSecs: MutableState<number>
  readonly music: HostMusicFrameContext
  readonly musicScene: MutableState<MusicFrameResult['scene'] | null>
}

export const freezePendingTravel = (
  overlays: HostFrameContext['h5c']['services']['overlays'],
  freezeTravel: HostFrameContext['freezeTravel'],
): boolean => {
  const arrival = overlays.travel.pending()
  return arrival !== undefined && !overlays.ending.isOpen() && (freezeTravel?.(arrival.destination) ?? false)
}

export const runHostSessionFrame = (context: HostFrameContext): Effect.Effect<void, unknown> =>
  context.frameBoundary.frame(Effect.gen(function* () {
    if (context.isFrozen?.()) return
    const nowSecs = context.readNow()
    context.beginStageTimings()
    context.renderLoading(nowSecs)
    context.renderSaveIndicator(nowSecs)
    context.renderNetwork(nowSecs)
    // A rejected axis reading has already released the gamepad's held input;
    // the frame goes on without it rather than stopping the game loop.
    const gamepadPolled = yield* Effect.result(context.pollGamepad)
    if (Result.isFailure(gamepadPolled)) {
      console.error('[gamepad] axes rejected; gamepad input released', gamepadPolled.failure)
    }
    yield* runHostFrame({
      input: { snapshot: () => Effect.runSync(context.input.snapshot), endFrame: context.input.endFrame },
      fixedStep: context.fixedStep,
      nativeInputQueue: context.h5a.state.nativeInputQueue,
      previousFrameSecs: context.previousFrameSecs,
      firstFrameSecs: context.firstFrameSecs,
      clampDelta: context.clampDelta,
      // The tick's own look result is always false; orientation saves rely on this.
      look: (frameInput, frameDeltaSecs) => {
        if (applyFrameLook(context.h5a, frameInput, frameDeltaSecs, (x, y) => {
          const previous = context.appliedMovement.get()
          context.appliedMovement.set({ x: previous.x + x, y: previous.y + y })
        })) context.markSessionDirty('continuous')
        context.processedFrames.set(context.processedFrames.get() + 1)
      },
      tick: ({ input, tick }, nativeInputQueue) => context.timings.timed('host:tick', Effect.gen(function* () {
        const ticksTotal = context.ticksTotal.get() + 1
        context.ticksTotal.set(ticksTotal)
        const frame = runTickFrameInput({ ...context.h5a, state: { ...context.h5a.state, nativeInputQueue } }, nowSecs, input)
        if (frame?.hoveredHotbarIndex !== undefined) yield* context.h5a.swapHoveredWithHotbar(frame.hoveredHotbarIndex)
        yield* context.updateHeldToolInput(frame)
        if (frame === undefined) {
          if (context.multiplayerInboundStage !== undefined) {
            yield* context.multiplayerInboundStage.run(DeltaTimeSecs(0)).pipe(Effect.provide(BrowserClockLayer))
            yield* context.h5a.drainMultiplayerInbound()
            context.h5a.drainCraftingInbound()
            context.h5a.drainAnvilInbound()
            context.h5a.drainEnchantingInbound()
            context.h5a.drainPlayerDamageInbound()
          }
          return 'continue' as const
        }
        const weatherContext = {
          h5a: context.h5a,
          applyPlayerDamage: context.h5b.applyPlayerDamage,
          time: context.h5c.services.time,
          showLightning: context.showLightning,
        }
        yield* submitWeatherInput(weatherContext, frame.dead)
        const movement = yield* runTickPlayerMovement(context.h5a, frame)
        // A defected tick stage has already failed the boot; the frame stops there.
        if (movement === undefined) return 'halt' as const
        yield* context.h5c.services.pickBlock.follow
        const postFrame = yield* runTickPostFrame(context.h5b, { frame, movement, ticksTotal })
        yield* runTickPostFrameGameplay(context.h5c, { frame, movement, postFrame, nowSecs, simulationTick: tick })
        yield* applyWeatherEvents(weatherContext, nowSecs, postFrame.dimensionChanged)
        yield* runCaveAmbience({
          h5a: context.h5a,
          audio: context.h5b.audio,
          random: Math.random,
          remainingSecs: context.caveAmbienceRemainingSecs,
        }, frame.dead)
        recordPressurePlateSample(context.h5c.services.pressurePlateObservation, Number(tick), postFrame.dimensionAfterFrame,
          input.pressed.has('KeyD'), (dimension, plate, lamp) => {
            // The frame boundary excludes QA writes; both reads run synchronously after this tick's gameplay writes.
            const occupied = context.h5b.pressurePlateOccupancy.get(context.h5c.services.leverKeyOf({
              dimension, position: plate,
            }))?.occupied ?? false
            const store = context.h5b.dimensionContexts.get(dimension)?.chunkStore
            const reading = store === undefined ? undefined : Effect.runSync(store.getBlock(lamp))
            return { occupied, block: reading?._tag === 'Block' ? reading.block : null }
          })
        return 'continue' as const
      })),
      presents: () => !context.paused(),
      present: ({ partialTick, simulationTick, timing }) => Effect.gen(function* () {
        const presentationStages = yield* Effect.exit(context.runFrameStages(timing.deltaSecs))
        if (Exit.isFailure(presentationStages)) {
          context.failBoot('a frame stage defected', presentationStages.cause)
          return
        }
        yield* context.drainChunkRenderFaults()
        const { overlays, streamAround } = context.h5c.services
        const currentArrival = overlays.travel.pending()
        const streamBudget = {
          minimum: TRAVEL_CHUNKS_PER_FRAME,
          budgetMs: Math.max(0, timing.raw * 250),
          now: () => Number(context.readNow()) * 1000,
        } as const
        if (currentArrival !== undefined && !overlays.ending.isOpen()) {
          const load = streamAround(context.h5a.currentChunkContext(), currentArrival.x, currentArrival.z, streamBudget)
          const { departure } = currentArrival
          const loaded = departure === undefined
            ? Option.some(yield* load)
            : yield* recoverTravel(load, context.h5a.playerApi.restore(departure.pose, departure.dimension), () => {
              context.h5b.alignActiveDimension(departure.dimension)
              context.h5b.resetSimState(true)
              context.markSessionDirty()
              overlays.travel.cancel()
              context.h5b.notify('travelFailed')
            })
          if (Option.isSome(loaded)) {
            const frozen = freezePendingTravel(overlays, context.freezeTravel)
            overlays.travel.progress(loaded.value.done, loaded.value.total, frozen)
            if (frozen) return
          }
        } else if (currentArrival === undefined && !overlays.ending.isOpen()) {
          const { feetPosition } = yield* context.h5a.playerApi.pose
          yield* streamAround(context.h5a.currentChunkContext(), feetPosition.x, feetPosition.z, streamBudget)
        }
        yield* runFramePresentation(
          { ...context.h5c, updateDebugOverlay: context.updateDebugOverlay },
          // The overlay's frame rate reads the unclamped delta.
          { partialTick, simulationTick, raw: yield* Effect.fromResult(DeltaTimeSecs.result(timing.raw)), nowSecs },
        )
        const musicResult = yield* updateHostMusic(context.music, nowSecs)
        context.musicScene.set(musicResult.scene)
      }),
    }, nowSecs)
  }))

export const runHostStages = (
  stages: Result.Result.Success<ReturnType<typeof splitStages>>['tickStages'],
  timings: Pick<StageTimings, 'timed'>,
): ((deltaSecs: DeltaTimeSecs) => Effect.Effect<void>) => (deltaSecs) =>
  Effect.provide(Effect.forEach(stages, (stage) => timings.timed(stage.id, stage.run(deltaSecs)), { discard: true }), BrowserClockLayer)

export const reportHostComposition = (
  game: { readonly warnings: ReadonlyArray<unknown>; readonly plan: { readonly order: ReadonlyArray<string> } },
  stageReport: HTMLElement,
): void => {
  // Reported, never enforced — `domain/composition.ts` on why a dangling `after`
  // is legal and still worth printing.
  for (const warning of game.warnings) {
    console.warn(`[mc-compose] ${warning}`)
  }

  // The resolved total order, in the DOM. This is (a) of docs/testing.md §3.4
  // observable in the browser: `test/e2e/roster-frame-order.test.ts` proves it
  // headless from a transcript, and this is the same claim about the modules
  // actually loaded.
  stageReport.setAttribute('data-stage-order', game.plan.order.join(' '))
  stageReport.setAttribute('data-stage-count', String(game.plan.order.length))
}

export type HostFrameState = {
  readonly caveAmbienceRemainingSecs: MutableState<number>
  readonly musicScene: MutableState<MusicFrameResult['scene'] | null>
  readonly previousSecs: MutableState<MonotonicTimeSecs | undefined>
  readonly previousFrameSecs: MutableState<MonotonicTimeSecs | undefined>
  readonly framesTotal: MutableState<number>
  readonly fpsCounter: MutableState<FpsCounter>
  readonly ticksTotal: MutableState<number>
  readonly processedFrames: MutableState<number>
  /** Mouse input accepted by view calculation, before sensitivity and other input sources. */
  readonly appliedMovement: MutableState<{ readonly x: number; readonly y: number }>
}

export const createHostFrameState = (): HostFrameState => ({
  caveAmbienceRemainingSecs: createMutableState(caveAmbienceInterval(Math.random)),
  musicScene: createMutableState<MusicFrameResult['scene'] | null>(null),
  previousSecs: createMutableState<MonotonicTimeSecs | undefined>(undefined),
  previousFrameSecs: createMutableState<MonotonicTimeSecs | undefined>(undefined),
  framesTotal: createMutableState(0),
  fpsCounter: createMutableState(emptyFpsCounter),
  ticksTotal: createMutableState(0),
  processedFrames: createMutableState(0),
  appliedMovement: createMutableState({ x: 0, y: 0 }),
})

import type { HostBootFailure } from './host-boot'
import { DeltaTimeSecs, type MonotonicTimeSecs } from '@nerima-games/mc-kernel'
import type { InputServiceApi } from '@nerima-games/mc-render'
import { Cause, Effect, Exit, Result } from 'effect'
import { collectStages, composeGame, STANDARD_STAGE_SKELETON } from '@nerima-games/mc-compose'

import { BrowserClockLayer } from '../clock'
import { registerHostModules, splitStages, type HostGameModule, type HostModulesDeps } from '../host-modules'
import { makeFrameBoundary, type FrameBoundary } from '../frame-boundary-queue'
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
import { updateHostMusic, type HostMusicFrameContext } from './host-audio'
import { recordPressurePlateSample } from '../pressure-plate-observation'
import { beginProfileFrame, beginProfileTick, endProfileFrame, endProfileTick, profileEffect, profilePlate, profileStage, profileSync, profileTickPlate, startProfilePhase } from '../diag/frame-profile'
import { QA_REDSTONE_PLATE_LAMP } from '../qa-fixtures'
import { Ref } from 'effect'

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
  readonly renderLoading: (now: MonotonicTimeSecs) => void
  readonly renderSaveIndicator: (now: MonotonicTimeSecs) => void
  readonly pollGamepad: Effect.Effect<unknown, unknown>
  readonly input: InputServiceApi
  readonly fixedStep: FixedStepFrameLoop
  readonly previousFrameSecs: MutableState<MonotonicTimeSecs | undefined>
  readonly ticksTotal: MutableState<number>
  readonly firstFrameSecs: number
  readonly clampDelta: (raw: number) => DeltaTimeSecs
  readonly markSessionDirty: () => void
  readonly paused: () => boolean
  readonly h5a: H5aTickContext
  readonly h5b: H5bPostFrameContext
  readonly h5c: H5cTickContext
  readonly runFrameStages: (delta: DeltaTimeSecs) => Effect.Effect<unknown, unknown>
  readonly drainChunkRenderFaults: () => Effect.Effect<void, unknown>
  readonly updateDebugOverlay: Parameters<typeof runFramePresentation>[0]['updateDebugOverlay']
  readonly failBoot: HostBootFailure
  readonly music: HostMusicFrameContext
}

export const runHostSessionFrame = (context: HostFrameContext): Effect.Effect<void, unknown> =>
  context.frameBoundary.frame(Effect.gen(function* () {
    beginProfileFrame()
    const nowSecs = context.readNow()
    context.renderLoading(nowSecs)
    context.renderSaveIndicator(nowSecs)
    // A rejected axis reading has already released the gamepad's held input;
    // the frame goes on without it rather than stopping the game loop.
    const gamepadPolled = yield* Effect.result(context.pollGamepad)
    if (Result.isFailure(gamepadPolled)) {
      console.error('[gamepad] axes rejected; gamepad input released', gamepadPolled.failure)
    }
    yield* runHostFrame({
      input: context.input,
      fixedStep: context.fixedStep,
      previousFrameSecs: context.previousFrameSecs,
      firstFrameSecs: context.firstFrameSecs,
      clampDelta: context.clampDelta,
      // The tick's own look result is always false; orientation saves rely on this.
      look: (frameInput, frameDeltaSecs) => {
        if (applyFrameLook(context.h5a, frameInput, frameDeltaSecs)) context.markSessionDirty()
      },
      tick: ({ input, index, tick }) => Effect.gen(function* () {
        beginProfileTick(index, Number(tick))
        // Counted per tick: dropped-item pickup eligibility is in ticks.
        const ticksTotal = context.ticksTotal.get() + 1
        context.ticksTotal.set(ticksTotal)
        const frame = profileSync('input', () => runTickFrameInput(context.h5a, nowSecs, input))
        if (frame === undefined) return 'continue' as const
        const movement = yield* profileEffect('movement', runTickPlayerMovement(context.h5a, frame))
        // A defected tick stage has already failed the boot; the frame stops there.
        if (movement === undefined) return 'halt' as const
        const postFrame = yield* profileEffect('postFrame', runTickPostFrame(context.h5b, { frame, movement, ticksTotal }))
        const endGameplay = startProfilePhase('gameplay')
        yield* runTickPostFrameGameplay(context.h5c, { frame, movement, postFrame, nowSecs })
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
        endGameplay()
        profileTickPlate(() => {
          const pose = Effect.runSync(context.h5a.playerApi.pose)
          const block = Effect.runSync(context.h5a.currentChunkStore.getBlock(QA_REDSTONE_PLATE_LAMP))
          const plate = [...context.h5b.pressurePlateOccupancy.values()].find((entry) =>
            entry.position.x === 10 && entry.position.y === 65 && entry.position.z === 10)
          return { feet: pose.feetPosition, occupied: plate?.occupied ?? false, blockTag: block._tag,
            lamp: block._tag === 'Block' ? block.block : null, resident: context.h5a.currentChunkContext().streamLoaded.has('0,0'),
            pressed: [...input.pressed] }
        })
        return 'continue' as const
      }).pipe(Effect.ensuring(Effect.sync(endProfileTick))),
      presents: () => !context.paused(),
      present: ({ partialTick, simulationTick, timing }) => Effect.gen(function* () {
        const presentationStages = yield* Effect.exit(profileEffect('stages', context.runFrameStages(timing.deltaSecs)))
        if (Exit.isFailure(presentationStages)) {
          context.failBoot('a frame stage defected', presentationStages.cause)
          return
        }
        yield* context.drainChunkRenderFaults()
        const endPresentation = startProfilePhase('presentation')
        yield* runFramePresentation(
          { ...context.h5c, updateDebugOverlay: context.updateDebugOverlay },
          // The overlay's frame rate reads the unclamped delta.
          { partialTick, simulationTick, raw: yield* Effect.fromResult(DeltaTimeSecs.result(timing.raw)), nowSecs },
        )
        endPresentation()
        yield* updateHostMusic(context.music, nowSecs)
      }),
    }, nowSecs)
    profilePlate(() => {
      const pose = Effect.runSync(context.h5a.playerApi.pose)
      const block = Effect.runSync(context.h5a.currentChunkStore.getBlock(QA_REDSTONE_PLATE_LAMP))
      const plate = [...context.h5b.pressurePlateOccupancy.values()].find((entry) =>
        entry.position.x === 10 && entry.position.y === 65 && entry.position.z === 10)
      return { feet: pose.feetPosition, grounded: Effect.runSync(Ref.get(context.h5a.simState.isGrounded)),
        occupied: plate?.occupied ?? false, resident: context.h5a.currentChunkContext().streamLoaded.has('0,0'),
        lamp: block._tag === 'Block' ? block.block : null, paused: context.paused() }
    })
  }).pipe(Effect.ensuring(Effect.sync(() => endProfileFrame(context.paused())))))

export const runHostStages = (
  stages: Result.Result.Success<ReturnType<typeof splitStages>>['tickStages'],
): ((deltaSecs: DeltaTimeSecs) => Effect.Effect<void>) => (deltaSecs) =>
  Effect.provide(Effect.forEach(stages, (stage) => profileStage(stage.id, stage.run(deltaSecs)), { discard: true }), BrowserClockLayer)

export const reportHostComposition = (
  game: { readonly warnings: ReadonlyArray<unknown>; readonly plan: { readonly order: ReadonlyArray<string> } },
  stageList: HTMLElement,
): void => {
  // Reported, never enforced — `domain/composition.ts` on why a dangling `after`
  // is legal and still worth printing.
  for (const warning of game.warnings) {
    console.warn(`[mc-compose] ${warning}`)
  }

  // The resolved total order, in the DOM. This is (a) of docs/testing.md §3.4
  // made visible in the browser: `test/e2e/roster-frame-order.test.ts` proves it
  // headless from a transcript, and this is the same claim about the modules
  // actually loaded.
  stageList.textContent = game.plan.order.join(' ')
  stageList.setAttribute('data-stage-count', String(game.plan.order.length))
}

export type HostFrameState = {
  readonly previousSecs: MutableState<MonotonicTimeSecs | undefined>
  readonly previousFrameSecs: MutableState<MonotonicTimeSecs | undefined>
  readonly framesTotal: MutableState<number>
  readonly ticksTotal: MutableState<number>
  readonly renderedCaptionSignature: MutableState<string | undefined>
}

export const createHostFrameState = (): HostFrameState => ({
  previousSecs: createMutableState<MonotonicTimeSecs | undefined>(undefined),
  previousFrameSecs: createMutableState<MonotonicTimeSecs | undefined>(undefined),
  framesTotal: createMutableState(0),
  ticksTotal: createMutableState(0),
  renderedCaptionSignature: createMutableState<string | undefined>(undefined),
})

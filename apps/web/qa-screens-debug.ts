/**
 * Capture freeze pauses frame-driven game time, UI clocks, weather, day and night,
 * mobs, physics, and animations already running. It does not suspend thunder
 * audio timers, hidden-tab networking, or animations started while frozen.
 * The wall-clock offset remains in persisted timestamps after unfreeze.
 *
 * holdLoading discards releases made before a hold starts. Check status for the
 * requested stage before releasing it; repeated releases return null.
 */
import { Effect, Schema } from 'effect'
import { EntityHealthPoints, PositionAxis, QaOperationNameSchema, isItemType, type QaOperation } from '@nerima-games/mc-kernel'
import { COW_KIND, SHEEP_KIND, initialBehaviourOfKind } from '@nerima-games/mx-gameplay'
import { FoodSaturation, HungerPoints, type TimeServiceApi } from '@nerima-games/mc-sim'
import type { OwnerBackedWorld } from './owner-backed-services'
import { MAX_SWIMMING_OXYGEN_SECS, type PlayerSwimmingRuntimeState } from './player-swimming-runtime'
import { POINTER_STATES, type PointerState } from './pointer-state'
import { makeQaNamespaces } from './qa-surface'

const loadingStages = ['generation-0.25', 'generation-0.5', 'render-preparation-0.75'] as const
type LoadingStage = typeof loadingStages[number]
const loadingCommandInput: Schema.Literals<readonly ['status', 'release']> = Schema.Literals(['status', 'release'])
type ScreensLoadingHold = {
  readonly operation: QaOperation<typeof loadingCommandInput, typeof Schema.Unknown, never>
  readonly wait: (stage: LoadingStage, signal?: AbortSignal) => Promise<void>
}

export const createScreensLoadingHold = (initial: unknown): ScreensLoadingHold => {
  const stage = Schema.decodeUnknownSync(Schema.UndefinedOr(Schema.Literals(loadingStages)))(initial)
  let held: LoadingStage | undefined
  let release: (() => void) | undefined
  const operation = {
    name: Schema.decodeUnknownSync(QaOperationNameSchema)('holdLoading'),
    input: loadingCommandInput, output: Schema.Unknown,
    run: (action: 'status' | 'release') => Effect.sync(() => {
      const current = held ?? null
      if (action === 'release') { release?.(); release = undefined; held = undefined }
      return current
    }),
  }
  return {
    operation,
    wait: (current: LoadingStage, signal?: AbortSignal): Promise<void> => {
      if (stage !== current) return Promise.resolve()
      if (signal?.aborted === true) return Promise.resolve()
      held = current
      return new Promise((resolve) => {
        const finish = (): void => {
          signal?.removeEventListener('abort', finish)
          release = undefined
          held = undefined
          resolve()
        }
        release = finish
        signal?.addEventListener('abort', finish, { once: true })
      })
    },
  }
}

const flushHoldInput: Schema.Literals<readonly ['arm', 'status', 'release']> = Schema.Literals(['arm', 'status', 'release'])
type ScreensFlushHold = {
  readonly operation: QaOperation<typeof flushHoldInput, typeof Schema.Unknown, never>
  readonly wait: () => Promise<void>
}

/**
 * Save stop hook: once armed, the next save waits until released. `holdFlush` stops the
 * save-and-quit flush (S13 stage 1), `holdSave` the background save (S14 retrying).
 */
export const createScreensFlushHold = (name: 'holdFlush' | 'holdSave' = 'holdFlush'): ScreensFlushHold => {
  let armed = false
  let release: (() => void) | undefined
  const operation = {
    name: Schema.decodeUnknownSync(QaOperationNameSchema)(name),
    input: flushHoldInput, output: Schema.Unknown,
    run: (action: 'arm' | 'status' | 'release') => Effect.sync(() => {
      if (action === 'arm') armed = true
      if (action === 'release') { armed = false; release?.(); release = undefined }
      return { armed, holding: release !== undefined }
    }),
  }
  return {
    operation,
    wait: () => {
      if (!armed) return Promise.resolve()
      return new Promise((resolve) => { release = resolve })
    },
  }
}

type ScreensDebugDeps = {
  readonly enabled: boolean
  readonly loadingHold: ReturnType<typeof createScreensLoadingHold>
  readonly flushHold: ScreensFlushHold
  readonly saveHold: ScreensFlushHold
  readonly setPointerState: (state: PointerState) => void
  readonly freeze: () => void
  readonly armTravelFreeze: (destination: 'overworld' | 'nether' | 'end') => void
  readonly unfreeze: () => void
  readonly world: OwnerBackedWorld
  readonly time: TimeServiceApi
  readonly getSwimmingState: () => PlayerSwimmingRuntimeState
  readonly setSwimmingState: (state: PlayerSwimmingRuntimeState) => void
  readonly atFrameBoundaryEffect: <A, E>(work: Effect.Effect<A, E>) => Effect.Effect<A, E>
  readonly markSessionDirty: () => void
  readonly renderPlayerUi: () => void
  readonly setLanguage: (language: 'ja' | 'en') => void
}

export const makeScreensDebugNamespaces = (deps: ScreensDebugDeps): ReturnType<typeof makeQaNamespaces> => {
  if (!deps.enabled) return []
  const frameOperation = <Input extends Schema.Codec<unknown>>(
    name: string, input: Input, run: (value: Input['Type']) => Effect.Effect<unknown, unknown>,
  ): QaOperation<Input, typeof Schema.Unknown, unknown> => ({
    name: Schema.decodeUnknownSync(QaOperationNameSchema)(name), input, output: Schema.Unknown,
    run: (value) => deps.atFrameBoundaryEffect(Effect.suspend(() => run(value))),
  })
  return makeQaNamespaces([{
    namespace: 'screens.debug',
    observe: {},
    command: {
      holdLoading: deps.loadingHold.operation,
      holdFlush: deps.flushHold.operation,
      holdSave: deps.saveHold.operation,
      setPointerState: frameOperation('setPointerState', Schema.Literals(POINTER_STATES), (state) => Effect.sync(() => { deps.setPointerState(state); return state })),
      setLanguage: frameOperation('setLanguage', Schema.Literals(['ja', 'en']), (language) => Effect.sync(() => { deps.setLanguage(language); return null })),
      freeze: frameOperation('freeze', Schema.Null, () => Effect.sync(() => { deps.freeze(); return null })),
      freezeTravel: frameOperation('freezeTravel', Schema.Literals(['overworld', 'nether', 'end']), (destination) => Effect.sync(() => { deps.armTravelFreeze(destination); return null })),
      unfreeze: frameOperation('unfreeze', Schema.Null, () => Effect.sync(() => { deps.unfreeze(); return null })),
      setTime: frameOperation('setTime', Schema.Number, (ticks) => Effect.gen(function* () {
        if (!Number.isSafeInteger(ticks) || ticks < 0) return yield* Effect.fail(new Error('Invalid tick'))
        const current = yield* deps.time.snapshot
        yield* deps.time.restore({ ...current, ticks })
        deps.markSessionDirty()
        return null
      })),
      setVitals: frameOperation('setVitals', Schema.Struct({ health: Schema.Number, hunger: Schema.Number, oxygen: Schema.Number }), (input) => Effect.gen(function* () {
        const current = yield* deps.world.vitals.snapshot
        if (!Number.isFinite(input.health) || input.health < 0 || input.health > current.maxHealthPoints
          || !Number.isFinite(input.hunger) || input.hunger < 0 || input.hunger > current.maxHungerPoints
          || !Number.isFinite(input.oxygen) || input.oxygen < 0 || input.oxygen > MAX_SWIMMING_OXYGEN_SECS) return yield* Effect.fail(new Error('Invalid vitals'))
        yield* deps.world.vitals.restore({ ...current, healthPoints: EntityHealthPoints(input.health), hungerPoints: HungerPoints(input.hunger), saturation: FoodSaturation(Math.min(current.saturation, input.hunger)) })
        deps.setSwimmingState({ ...deps.getSwimmingState(), oxygenSecs: input.oxygen })
        deps.markSessionDirty()
        deps.renderPlayerUi()
        return null
      })),
      give: frameOperation('give', Schema.Struct({ item: Schema.String, count: Schema.Number }), (input) => Effect.gen(function* () {
        if (!isItemType(input.item) || !Number.isSafeInteger(input.count) || input.count <= 0) return yield* Effect.fail(new Error('Invalid item or count'))
        const leftover = yield* deps.world.inventory.add(input.item, input.count)
        deps.markSessionDirty()
        deps.renderPlayerUi()
        return { leftover }
      })),
      spawn: frameOperation('spawn', Schema.Struct({ kind: Schema.Literals(['cow', 'sheep']), x: Schema.Number, y: Schema.Number, z: Schema.Number }), (input) => Effect.gen(function* () {
        if (![input.x, input.y, input.z].every(Number.isFinite)) return yield* Effect.fail(new Error('Invalid position'))
        const kind = input.kind === 'cow' ? COW_KIND : SHEEP_KIND
        const pose = yield* deps.world.player.pose
        const feetPosition = yield* Effect.try({ try: () => ({
          x: PositionAxis(pose.feetPosition.x + input.x), y: PositionAxis(pose.feetPosition.y + input.y), z: PositionAxis(pose.feetPosition.z + input.z),
        }), catch: (error) => error })
        const entity = yield* deps.world.entities.spawn({ kind, feetPosition, healthPoints: EntityHealthPoints(10), behaviour: initialBehaviourOfKind(kind) })
        deps.markSessionDirty()
        return entity
      })),
    },
  }])
}

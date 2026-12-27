import { Effect, Option, Schema } from 'effect'
import { BlockAxis, EntityHealthPoints, EntityKind, NonNegativeTickCount, PositionAxis, QaOperationNameSchema, blockIdOf, blockPosition, isBlockType, isEntityType, type QaOperation } from '@nerima-games/mc-kernel'
import { StatusEffectStateSchema, initialBehaviourOfKind, isHostileMobSnapshot, restoreStatusEffects, type GameplayFrameState, type MobBehaviour } from '@nerima-games/mx-gameplay'
import { ExperienceDelta, UNCHANGED, addExperience, changed } from '@nerima-games/mc-sim'
import type { ChunkStoreApi } from '@nerima-games/mc-worldgen'
import type { GameplayCommitServices } from './host-modules'
import { makeScreensDebugNamespaces } from './qa-screens-debug'
import { jsonValue, makeQaNamespaces } from './qa-surface'

type DebugDeps = Parameters<typeof makeScreensDebugNamespaces>[0] & {
  readonly chunkStore: ChunkStoreApi
  readonly gameplayState: GameplayFrameState
  readonly commit: GameplayCommitServices
  readonly markRedstoneDirty: () => void
}

type EcosystemMob = Extract<MobBehaviour, { readonly _tag: 'EcosystemMob' }>

const agedBehaviour = (behaviour: MobBehaviour, ticks: number): MobBehaviour => {
  if (isHostileMobSnapshot(behaviour)) {
    const inner = behaviour.behaviour
    return inner?._tag === 'EcosystemMob' ? { ...behaviour, behaviour: agedEcosystem(inner, ticks) } : behaviour
  }
  return behaviour?._tag === 'EcosystemMob' ? agedEcosystem(behaviour, ticks) : behaviour
}

const agedEcosystem = (state: EcosystemMob, ticks: number): EcosystemMob => {
  if (state.animal === undefined) return state
  const left = (value: number) => NonNegativeTickCount(Math.max(0, value - ticks))
  return { ...state, animal: {
    ...state.animal,
    growthTicks: left(state.animal.growthTicks),
    breedingCooldownTicks: left(state.animal.breedingCooldownTicks),
  } }
}

export const makeDebugNamespaces = (deps: DebugDeps): ReturnType<typeof makeQaNamespaces> => {
  if (!deps.enabled) return []
  const screenCommands = makeScreensDebugNamespaces(deps)[0]?.command ?? {}
  const sharedCommands = Object.fromEntries(Object.entries(screenCommands).filter(([name]) => ['give', 'setTime', 'setVitals'].includes(name)))
  const frameOperation = <Input extends Schema.Codec<unknown>>(
    name: string, input: Input, run: (value: Input['Type']) => Effect.Effect<unknown, unknown>,
  ): QaOperation<Input, typeof Schema.Unknown, unknown> => ({
    name: Schema.decodeUnknownSync(QaOperationNameSchema)(name), input, output: Schema.Unknown,
    run: (value) => deps.atFrameBoundaryEffect(Effect.suspend(() => run(value))).pipe(Effect.map(jsonValue)),
  })
  return makeQaNamespaces([{
    namespace: 'world.debug', observe: {}, command: {
      ...sharedCommands,
      // Block coordinates are absolute in the active dimension.
      setBlock: frameOperation('setBlock', Schema.Struct({ block: Schema.String, x: Schema.Number, y: Schema.Number, z: Schema.Number }), (input) => Effect.gen(function* () {
        if (!isBlockType(input.block)) return yield* Effect.fail(new Error('Invalid block'))
        const id = Option.getOrThrow(blockIdOf(input.block))
        const position = yield* Effect.try({ try: () => blockPosition(BlockAxis(input.x), BlockAxis(input.y), BlockAxis(input.z)), catch: (error) => error })
        const outcome = yield* deps.chunkStore.setBlock(position, id)
        if (outcome._tag === 'ChunkNotLoaded' || outcome._tag === 'OutOfWorld') return yield* Effect.fail(new Error(outcome._tag))
        if (outcome._tag === 'Written') {
          deps.markRedstoneDirty()
          deps.markSessionDirty()
        }
        return outcome
      })),
      // Spawn coordinates are offsets from the player's feet.
      spawn: frameOperation('spawn', Schema.Struct({ kind: Schema.String, x: Schema.Number, y: Schema.Number, z: Schema.Number }), (input) => Effect.gen(function* () {
        if (!isEntityType(input.kind) || ![input.x, input.y, input.z].every(Number.isFinite)) return yield* Effect.fail(new Error('Invalid entity or position'))
        const kind = EntityKind(input.kind)
        const pose = yield* deps.world.player.pose
        const feetPosition = yield* Effect.try({ try: () => ({
          x: PositionAxis(pose.feetPosition.x + input.x), y: PositionAxis(pose.feetPosition.y + input.y), z: PositionAxis(pose.feetPosition.z + input.z),
        }), catch: (error) => error })
        const entity = yield* deps.world.entities.spawn({ kind, feetPosition, healthPoints: EntityHealthPoints(10), behaviour: initialBehaviourOfKind(kind) })
        deps.markSessionDirty()
        return entity
      })),
      // Growing up takes 20 minutes and the breeding cooldown five; this takes `ticks` off both for every animal.
      ageAnimals: frameOperation('ageAnimals', Schema.Struct({ ticks: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)) }), ({ ticks }) =>
        deps.world.entities.sweep((entity) => {
          const behaviour = agedBehaviour(entity.behaviour, ticks)
          return {
            transition: behaviour === entity.behaviour
              ? UNCHANGED
              : changed({ feetPosition: entity.feetPosition, healthPoints: entity.healthPoints, behaviour }),
            emit: undefined,
          }
        }).pipe(Effect.andThen(Effect.sync(() => { deps.markSessionDirty(); return null })))),
      grantExperience: frameOperation('grantExperience', Schema.Struct({ amount: Schema.Int.check(Schema.isGreaterThan(0)) }), ({ amount }) => Effect.gen(function* () {
        yield* deps.world.vitals.restore(addExperience(yield* deps.world.vitals.snapshot, ExperienceDelta(amount)))
        deps.markSessionDirty()
        deps.renderPlayerUi()
        return null
      })),
      setStatusEffects: frameOperation('setStatusEffects', StatusEffectStateSchema, (state) => Effect.gen(function* () {
        yield* restoreStatusEffects(deps.gameplayState, state, deps.commit)
        deps.markSessionDirty()
        deps.renderPlayerUi()
        return null
      })),
    },
  }])
}

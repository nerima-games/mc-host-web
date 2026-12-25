import { Effect, Option, Schema } from 'effect'
import { BlockAxis, EntityHealthPoints, EntityKind, PositionAxis, QaOperationNameSchema, blockIdOf, blockPosition, isBlockType, isEntityType, type QaOperation } from '@nerima-games/mc-kernel'
import { StatusEffectStateSchema, initialBehaviourOfKind, restoreStatusEffects, type GameplayFrameState } from '@nerima-games/mx-gameplay'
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
      setStatusEffects: frameOperation('setStatusEffects', StatusEffectStateSchema, (state) => Effect.gen(function* () {
        yield* restoreStatusEffects(deps.gameplayState, state, deps.commit)
        deps.markSessionDirty()
        deps.renderPlayerUi()
        return null
      })),
    },
  }])
}

import { Effect, Schema } from 'effect'
import { EntityHealthPoints, PositionAxis, isItemType } from '@nerima-games/mc-kernel'
import { COW_KIND, SHEEP_KIND, initialBehaviourOfKind } from '@nerima-games/mx-gameplay'
import { FoodSaturation, HungerPoints, type TimeServiceApi } from '@nerima-games/mc-sim'
import type { OwnerBackedWorld } from './owner-backed-services'
import { MAX_SWIMMING_OXYGEN_SECS, type PlayerSwimmingRuntimeState } from './player-swimming-runtime'
import { makeQaNamespaces, makeQaOperation } from './qa-surface'

type ScreensDebugDeps = {
  readonly enabled: boolean
  readonly world: OwnerBackedWorld
  readonly time: TimeServiceApi
  readonly getSwimmingState: () => PlayerSwimmingRuntimeState
  readonly setSwimmingState: (state: PlayerSwimmingRuntimeState) => void
  readonly atFrameBoundary: <A>(run: () => A) => Promise<A>
  readonly markSessionDirty: () => void
  readonly renderPlayerUi: () => void
}

export const makeScreensDebugNamespaces = (deps: ScreensDebugDeps): ReturnType<typeof makeQaNamespaces> => {
  if (!deps.enabled) return []
  return makeQaNamespaces([{
    namespace: 'screens.debug',
    observe: {},
    command: {
      setTime: makeQaOperation('setTime', Schema.Number, (ticks) => deps.atFrameBoundary(() => {
        if (!Number.isSafeInteger(ticks) || ticks < 0) throw new Error('Invalid tick')
        const current = Effect.runSync(deps.time.snapshot)
        Effect.runSync(deps.time.restore({ ...current, ticks }))
        deps.markSessionDirty()
      })),
      setVitals: makeQaOperation('setVitals', Schema.Struct({ health: Schema.Number, hunger: Schema.Number, oxygen: Schema.Number }), (input) => deps.atFrameBoundary(() => {
        const current = Effect.runSync(deps.world.vitals.snapshot)
        if (!Number.isFinite(input.health) || input.health < 0 || input.health > current.maxHealthPoints
          || !Number.isFinite(input.hunger) || input.hunger < 0 || input.hunger > current.maxHungerPoints
          || !Number.isFinite(input.oxygen) || input.oxygen < 0 || input.oxygen > MAX_SWIMMING_OXYGEN_SECS) throw new Error('Invalid vitals')
        Effect.runSync(deps.world.vitals.restore({ ...current, healthPoints: EntityHealthPoints(input.health), hungerPoints: HungerPoints(input.hunger), saturation: FoodSaturation(Math.min(current.saturation, input.hunger)) }))
        deps.setSwimmingState({ ...deps.getSwimmingState(), oxygenSecs: input.oxygen })
        deps.markSessionDirty()
        deps.renderPlayerUi()
      })),
      give: makeQaOperation('give', Schema.Struct({ item: Schema.String, count: Schema.Number }), (input) => deps.atFrameBoundary(() => {
        if (!isItemType(input.item) || !Number.isSafeInteger(input.count) || input.count <= 0) throw new Error('Invalid item or count')
        const leftover = Effect.runSync(deps.world.inventory.add(input.item, input.count))
        deps.markSessionDirty()
        deps.renderPlayerUi()
        return { leftover }
      })),
      spawn: makeQaOperation('spawn', Schema.Struct({ kind: Schema.Literals(['cow', 'sheep']), x: Schema.Number, y: Schema.Number, z: Schema.Number }), (input) => deps.atFrameBoundary(() => {
        if (![input.x, input.y, input.z].every(Number.isFinite)) throw new Error('Invalid position')
        const kind = input.kind === 'cow' ? COW_KIND : SHEEP_KIND
        const pose = Effect.runSync(deps.world.player.pose)
        const entity = Effect.runSync(deps.world.entities.spawn({ kind, feetPosition: {
          x: PositionAxis(pose.feetPosition.x + input.x), y: PositionAxis(pose.feetPosition.y + input.y), z: PositionAxis(pose.feetPosition.z + input.z),
        }, healthPoints: EntityHealthPoints(10), behaviour: initialBehaviourOfKind(kind) }))
        deps.markSessionDirty()
        return entity
      })),
    },
  }])
}

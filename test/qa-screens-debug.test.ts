import { describe, expect, it } from 'vitest'
import { Effect, Layer, Schema } from 'effect'
import { QaNamespaceNameSchema, QaOperationNameSchema, WorldId } from '@nerima-games/mc-kernel'
import { makeTimeService, makeWorldCommitCoordinator } from '@nerima-games/mc-sim'
import { GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID, GAMEPLAY_VITALS_OWNER_ID, gameplayOwnerRegistrations, makeInMemoryWorld, type MobBehaviour } from '@nerima-games/mx-gameplay'
import { composeGame, QA_GLOBAL_KEY } from '@nerima-games/mc-compose'
import { makeOwnerBackedWorld } from '../apps/web/owner-backed-services'
import { initialPlayerSwimmingRuntimeState } from '../apps/web/player-swimming-runtime'
import { makeScreensDebugNamespaces } from '../apps/web/qa-screens-debug'
import { installQaDispatch, type QaDispatchTransport } from '../apps/web/qa-surface'

const fixture = async (enabled: boolean) => {
  const coordinator = await Effect.runPromise(makeWorldCommitCoordinator({ world: WorldId('screens-debug-test'), owners: gameplayOwnerRegistrations() }))
  const memory = await Effect.runPromise(makeInMemoryWorld<MobBehaviour>())
  const world = await Effect.runPromise(makeOwnerBackedWorld({ coordinator, world: memory, ownerIds: {
    player: GAMEPLAY_PLAYER_OWNER_ID, playerStorage: GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
    vitals: GAMEPLAY_VITALS_OWNER_ID, entities: GAMEPLAY_ENTITIES_OWNER_ID,
  } }))
  const time = await Effect.runPromise(makeTimeService())
  let swimming = initialPlayerSwimmingRuntimeState()
  const namespaces = makeScreensDebugNamespaces({ enabled, world, time,
    getSwimmingState: () => swimming, setSwimmingState: (next) => { swimming = next },
    atFrameBoundaryEffect: (work) => work, markSessionDirty: () => {}, renderPlayerUi: () => {},
  })
  const bridge = Effect.runSync(composeGame(namespaces.map((qa) => ({ name: qa.name, layers: Layer.empty, frameStages: [], qa })))).qaBridge
  const target: { [QA_GLOBAL_KEY]?: QaDispatchTransport } = {}
  installQaDispatch(target, bridge)
  const transport = target[QA_GLOBAL_KEY]
  if (transport === undefined) throw new Error('missing QA transport')
  const dispatch = (operation: string, input: unknown) => transport.dispatch(
    Schema.decodeUnknownSync(QaNamespaceNameSchema)('screens.debug'), Schema.decodeUnknownSync(QaOperationNameSchema)(operation), input,
  )
  return { world, time, getSwimming: () => swimming, dispatch }
}

describe('screens.debug', () => {
  it('does not register commands when disabled', async () => {
    const f = await fixture(false)
    expect(await f.dispatch('give', { item: 'stone', count: 1 })).toMatchObject({ _tag: 'Failure', error: { _tag: 'QaOperationNotFound' } })
    expect(Effect.runSync(f.world.inventory.countOf('stone'))).toBe(0)
  })
  it('sets absolute world ticks and rejects negative values', async () => {
    const f = await fixture(true)
    for (const tick of [0, 17999, 24000]) {
      expect(await f.dispatch('setTime', tick)).toMatchObject({ _tag: 'Success' })
      expect(Effect.runSync(f.time.snapshot).ticks).toBe(tick)
    }
    expect(await f.dispatch('setTime', -1)).toMatchObject({ _tag: 'Failure' })
    expect(Effect.runSync(f.time.snapshot).ticks).toBe(24000)
  })
  it('updates vitals and oxygen while preserving unrelated values', async () => {
    const f = await fixture(true)
    const before = Effect.runSync(f.world.vitals.snapshot)
    expect(await f.dispatch('setVitals', { health: 1, hunger: 0, oxygen: 0 })).toMatchObject({ _tag: 'Success' })
    expect(Effect.runSync(f.world.vitals.snapshot)).toMatchObject({ healthPoints: 1, hungerPoints: 0, saturation: 0, totalExperience: before.totalExperience })
    expect(f.getSwimming().oxygenSecs).toBe(0)
    expect(await f.dispatch('setVitals', { health: 21, hunger: 0, oxygen: 0 })).toMatchObject({ _tag: 'Failure' })
    expect(Effect.runSync(f.world.vitals.snapshot).healthPoints).toBe(1)
  })
  it('adds items and reports leftovers', async () => {
    const f = await fixture(true)
    for (const count of [1, 3]) {
      expect(await f.dispatch('give', { item: 'stone', count })).toEqual({ _tag: 'Success', value: { leftover: 0 } })
    }
    expect(Effect.runSync(f.world.inventory.countOf('stone'))).toBe(4)
    expect(await f.dispatch('give', { item: 'not-an-item', count: 1 })).toMatchObject({ _tag: 'Failure' })
    expect(Effect.runSync(f.world.inventory.countOf('stone'))).toBe(4)
  })
  it('spawns passive mobs at offsets from the player', async () => {
    const f = await fixture(true)
    const pose = Effect.runSync(f.world.player.pose)
    for (const kind of ['cow', 'sheep']) expect(await f.dispatch('spawn', { kind, x: 1, y: 0, z: -2 })).toMatchObject({ _tag: 'Success' })
    const entities = Effect.runSync(f.world.entities.snapshot).entities
    expect(entities.map((entity) => entity.kind)).toEqual(['cow', 'sheep'])
    for (const entity of entities) expect(entity.feetPosition).toEqual({ x: pose.feetPosition.x + 1, y: pose.feetPosition.y, z: pose.feetPosition.z - 2 })
    expect(await f.dispatch('spawn', { kind: 'zombie', x: 0, y: 0, z: 0 })).toMatchObject({ _tag: 'Failure' })
    expect(Effect.runSync(f.world.entities.snapshot).entities).toHaveLength(2)
  })
})

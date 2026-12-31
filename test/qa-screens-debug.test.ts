import { describe, expect, it, vi } from 'vitest'
import { Deferred, Effect, Layer, Schema } from 'effect'
import { EpochMillis, MonotonicTimeSecs, QaNamespaceNameSchema, QaOperationNameSchema, WorldId } from '@nerima-games/mc-kernel'
import { createScreensClock } from '../apps/web/clock'
import { makeTimeService, makeWorldCommitCoordinator } from '@nerima-games/mc-sim'
import { GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID, GAMEPLAY_VITALS_OWNER_ID, gameplayOwnerRegistrations, makeInMemoryWorld, type MobBehaviour } from '@nerima-games/mx-gameplay'
import { composeGame, QA_GLOBAL_KEY } from '@nerima-games/mc-compose'
import { createHostQaFrameBoundary } from '../apps/web/entrypoints/host-qa'
import { makeFrameBoundary } from '../apps/web/frame-boundary-queue'
import { makeOwnerBackedWorld } from '../apps/web/owner-backed-services'
import { initialPlayerSwimmingRuntimeState } from '../apps/web/player-swimming-runtime'
import { createScreensFlushHold, createScreensLoadingHold, makeScreensDebugNamespaces } from '../apps/web/qa-screens-debug'
import { installQaDispatch, type QaDispatchTransport } from '../apps/web/qa-surface'

const fixture = async (enabled: boolean, boundary?: ReturnType<typeof createHostQaFrameBoundary>) => {
  const coordinator = await Effect.runPromise(makeWorldCommitCoordinator({ world: WorldId('screens-debug-test'), owners: gameplayOwnerRegistrations() }))
  const memory = await Effect.runPromise(makeInMemoryWorld<MobBehaviour>())
  const world = await Effect.runPromise(makeOwnerBackedWorld({ coordinator, world: memory, ownerIds: {
    player: GAMEPLAY_PLAYER_OWNER_ID, playerStorage: GAMEPLAY_PLAYER_STORAGE_OWNER_ID,
    vitals: GAMEPLAY_VITALS_OWNER_ID, entities: GAMEPLAY_ENTITIES_OWNER_ID,
  } }))
  const time = await Effect.runPromise(makeTimeService())
  let swimming = initialPlayerSwimmingRuntimeState()
  const frameBoundary = vi.fn()
  const atFrameBoundaryEffect = <A, E>(work: Effect.Effect<A, E>): Effect.Effect<A, E> => {
    frameBoundary()
    return boundary ? boundary.atFrameBoundaryEffect(work) : work
  }
  const freeze = vi.fn()
  const armTravelFreeze = vi.fn()
  const unfreeze = vi.fn()
  const flushHold = createScreensFlushHold()
  const saveHold = createScreensFlushHold('holdSave')
  const setPointerState = vi.fn()
  const setLanguage = vi.fn()
  const markSessionDirty = vi.fn()
  const renderPlayerUi = vi.fn()
  const namespaces = makeScreensDebugNamespaces({ enabled, world, time, loadingHold: createScreensLoadingHold(undefined), flushHold, saveHold, setPointerState, setLanguage, freeze, unfreeze, armTravelFreeze,
    getSwimmingState: () => swimming, setSwimmingState: (next) => { swimming = next },
    atFrameBoundaryEffect, markSessionDirty, renderPlayerUi,
  })
  const bridge = Effect.runSync(composeGame(namespaces.map((qa) => ({ name: qa.name, layers: Layer.empty, frameStages: [], qa })))).qaBridge
  const target: { [QA_GLOBAL_KEY]?: QaDispatchTransport } = {}
  installQaDispatch(target, bridge)
  const transport = target[QA_GLOBAL_KEY]
  if (transport === undefined) throw new Error('missing QA transport')
  const dispatch = (operation: string, input: unknown) => transport.dispatch(
    Schema.decodeUnknownSync(QaNamespaceNameSchema)('screens.debug'), Schema.decodeUnknownSync(QaOperationNameSchema)(operation), input,
  )
  return { world, time, getSwimming: () => swimming, dispatch, frameBoundary, markSessionDirty, renderPlayerUi, freeze, unfreeze, armTravelFreeze, flushHold, setPointerState, setLanguage }
}

describe('screens.debug', () => {
  it('arms only a valid travel destination at the frame boundary', async () => {
    const f = await fixture(true)
    expect(await f.dispatch('freezeTravel', 'end')).toMatchObject({ _tag: 'Success' })
    expect(f.armTravelFreeze).toHaveBeenCalledExactlyOnceWith('end')
    expect(await f.dispatch('freezeTravel', 'invalid')).toMatchObject({ _tag: 'Failure' })
    expect(f.armTravelFreeze).toHaveBeenCalledOnce()
  })
  it('freezes and resumes both clocks without counting frozen time', () => {
    let elapsed = 0
    const clock = createScreensClock({
      monotonicSecs: Effect.sync(() => MonotonicTimeSecs(10 + elapsed)),
      wallClockEpochMillis: Effect.sync(() => EpochMillis(10000 + elapsed * 1000)),
    })
    for (const duration of [1, 3, 5]) {
      Effect.runSync(clock.freeze())
      Effect.runSync(clock.freeze())
      const before = Effect.runSync(clock.clock.monotonicSecs)
      const beforeWall = Effect.runSync(clock.clock.wallClockEpochMillis)
      elapsed += duration
      expect(Effect.runSync(clock.clock.monotonicSecs)).toBe(before)
      expect(Effect.runSync(clock.clock.wallClockEpochMillis)).toBe(beforeWall)
      Effect.runSync(clock.unfreeze())
      Effect.runSync(clock.unfreeze())
      elapsed += 2
      expect(Effect.runSync(clock.clock.monotonicSecs)).toBe(before + 2)
      expect(Effect.runSync(clock.clock.wallClockEpochMillis)).toBe(beforeWall + 2000)
    }
  })
  it('passes the requested capture language through the frame boundary', async () => {
    const f = await fixture(true)
    expect(await f.dispatch('setLanguage', 'en')).toMatchObject({ _tag: 'Success' })
    expect(f.setLanguage).toHaveBeenCalledWith('en')
    expect(f.frameBoundary).toHaveBeenCalledTimes(1)
    expect(await f.dispatch('setLanguage', 'fr')).toMatchObject({ _tag: 'Failure' })
    expect(f.setLanguage).toHaveBeenCalledTimes(1)
  })

  it('rejects invalid freeze commands without changing state', async () => {
    const f = await fixture(true)
    for (const operation of ['freeze', 'unfreeze']) {
      expect(await f.dispatch(operation, 'invalid')).toMatchObject({ _tag: 'Failure' })
      expect(f.freeze).not.toHaveBeenCalled()
      expect(f.unfreeze).not.toHaveBeenCalled()
    }
    expect(await f.dispatch('freeze', null)).toMatchObject({ _tag: 'Success' })
    expect(await f.dispatch('unfreeze', null)).toMatchObject({ _tag: 'Success' })
    expect(f.freeze).toHaveBeenCalledTimes(1)
    expect(f.unfreeze).toHaveBeenCalledTimes(1)
  })
  it('holds each configured loading stage until released', async () => {
    for (const stage of ['generation-0.25', 'generation-0.5', 'render-preparation-0.75'] as const) {
      const hold = createScreensLoadingHold(stage)
      let completed = false
      const waiting = hold.wait(stage).then(() => { completed = true })
      expect(Effect.runSync(hold.operation.run('status'))).toBe(stage)
      expect(completed).toBe(false)
      expect(Effect.runSync(hold.operation.run('release'))).toBe(stage)
      await waiting
      expect(completed).toBe(true)
      expect(Effect.runSync(hold.operation.run('status'))).toBeNull()
    }
    expect(() => createScreensLoadingHold('invalid')).toThrow()
  })
  it('releases a held loading stage when boot is interrupted', async () => {
    const hold = createScreensLoadingHold('generation-0.25')
    const controller = new AbortController()
    const waiting = hold.wait('generation-0.25', controller.signal)
    expect(Effect.runSync(hold.operation.run('status'))).toBe('generation-0.25')
    controller.abort()
    await waiting
    expect(Effect.runSync(hold.operation.run('status'))).toBeNull()
  })
  it('lets the flush through until armed, then holds it until released', async () => {
    const hold = createScreensFlushHold()
    await hold.wait()
    expect(Effect.runSync(hold.operation.run('arm'))).toEqual({ armed: true, holding: false })
    let completed = false
    const waiting = hold.wait().then(() => { completed = true })
    expect(Effect.runSync(hold.operation.run('status'))).toEqual({ armed: true, holding: true })
    await Promise.resolve()
    expect(completed).toBe(false)
    expect(Effect.runSync(hold.operation.run('release'))).toEqual({ armed: false, holding: false })
    await waiting
    expect(completed).toBe(true)
    await hold.wait()
  })
  it('forces the pointer state through the frame boundary and rejects unknown states', async () => {
    const f = await fixture(true)
    expect(await f.dispatch('setPointerState', 'Cooldown')).toMatchObject({ _tag: 'Success' })
    expect(f.setPointerState).toHaveBeenCalledExactlyOnceWith('Cooldown')
    expect(f.frameBoundary).toHaveBeenCalledTimes(1)
    expect(await f.dispatch('setPointerState', 'Sideways')).toMatchObject({ _tag: 'Failure' })
    expect(f.setPointerState).toHaveBeenCalledTimes(1)
  })
  it('discards releases before a hold and after it is released', async () => {
    const hold = createScreensLoadingHold('generation-0.25')
    expect(Effect.runSync(hold.operation.run('release'))).toBeNull()
    let completed = false
    const waiting = hold.wait('generation-0.25').then(() => { completed = true })
    expect(Effect.runSync(hold.operation.run('status'))).toBe('generation-0.25')
    expect(completed).toBe(false)
    expect(Effect.runSync(hold.operation.run('release'))).toBe('generation-0.25')
    await waiting
    expect(completed).toBe(true)
    expect(Effect.runSync(hold.operation.run('release'))).toBeNull()
    expect(Effect.runSync(createScreensLoadingHold(undefined).operation.run('release'))).toBeNull()
  })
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
    expect(f.frameBoundary).toHaveBeenCalledTimes(3)
    expect(f.markSessionDirty).toHaveBeenCalledTimes(3)
    expect(f.renderPlayerUi).not.toHaveBeenCalled()
    expect(await f.dispatch('setTime', -1)).toMatchObject({ _tag: 'Failure' })
    expect(Effect.runSync(f.time.snapshot).ticks).toBe(24000)
  })
  it('updates vitals and oxygen while preserving unrelated values', async () => {
    const f = await fixture(true)
    const before = Effect.runSync(f.world.vitals.snapshot)
    expect(await f.dispatch('setVitals', { health: 1, hunger: 0, oxygen: 0 })).toMatchObject({ _tag: 'Success' })
    expect(Effect.runSync(f.world.vitals.snapshot)).toMatchObject({ healthPoints: 1, hungerPoints: 0, saturation: 0, totalExperience: before.totalExperience })
    expect(f.getSwimming().oxygenSecs).toBe(0)
    expect(f.frameBoundary).toHaveBeenCalledTimes(1)
    expect(f.markSessionDirty).toHaveBeenCalledTimes(1)
    expect(f.renderPlayerUi).toHaveBeenCalledTimes(1)
    for (const input of [
      { health: 1, hunger: -1, oxygen: 0 }, { health: 1, hunger: 21, oxygen: 0 },
      { health: 1, hunger: 0, oxygen: -1 }, { health: 1, hunger: 0, oxygen: 16 },
    ]) {
      expect(await f.dispatch('setVitals', input)).toMatchObject({ _tag: 'Failure' })
      expect(Effect.runSync(f.world.vitals.snapshot).hungerPoints).toBe(0)
      expect(f.getSwimming().oxygenSecs).toBe(0)
    }
    expect(f.markSessionDirty).toHaveBeenCalledTimes(1)
    expect(f.renderPlayerUi).toHaveBeenCalledTimes(1)
    expect(await f.dispatch('setVitals', { health: 21, hunger: 0, oxygen: 0 })).toMatchObject({ _tag: 'Failure' })
    expect(Effect.runSync(f.world.vitals.snapshot).healthPoints).toBe(1)
  })
  it('adds items and reports leftovers', async () => {
    const f = await fixture(true)
    for (const count of [1, 3]) {
      expect(await f.dispatch('give', { item: 'stone', count })).toEqual({ _tag: 'Success', value: { leftover: 0 } })
    }
    expect(Effect.runSync(f.world.inventory.countOf('stone'))).toBe(4)
    expect(f.frameBoundary).toHaveBeenCalledTimes(2)
    expect(f.markSessionDirty).toHaveBeenCalledTimes(2)
    expect(f.renderPlayerUi).toHaveBeenCalledTimes(2)
    for (const count of [0, -1]) expect(await f.dispatch('give', { item: 'stone', count })).toMatchObject({ _tag: 'Failure' })
    expect(f.markSessionDirty).toHaveBeenCalledTimes(2)
    expect(await f.dispatch('give', { item: 'not-an-item', count: 1 })).toMatchObject({ _tag: 'Failure' })
    expect(Effect.runSync(f.world.inventory.countOf('stone'))).toBe(4)
  })
  it('returns items that do not fit in the inventory', async () => {
    const f = await fixture(true)
    const result = await f.dispatch('give', { item: 'stone', count: 100000 })
    const stored = Effect.runSync(f.world.inventory.countOf('stone'))
    expect(stored).toBeGreaterThan(0)
    expect(stored).toBeLessThan(100000)
    expect(result).toEqual({ _tag: 'Success', value: { leftover: 100000 - stored } })
  })
  it('holds a command until the active frame releases its lock', async () => {
    const boundary = Effect.runSync(makeFrameBoundary<never>())
    const f = await fixture(true, createHostQaFrameBoundary(boundary, () => {}, () => {}))
    const entered = Effect.runSync(Deferred.make<void>())
    const release = Effect.runSync(Deferred.make<void>())
    const frame = Effect.runPromise(boundary.frame(Effect.andThen(Deferred.succeed(entered, undefined), Deferred.await(release))))
    await Effect.runPromise(Deferred.await(entered))
    const command = f.dispatch('setTime', 777)
    expect(f.frameBoundary).toHaveBeenCalledTimes(1)
    expect(Effect.runSync(f.time.snapshot).ticks).not.toBe(777)
    expect(f.markSessionDirty).not.toHaveBeenCalled()
    Effect.runSync(Deferred.succeed(release, undefined))
    await frame
    expect(await command).toMatchObject({ _tag: 'Success' })
    expect(Effect.runSync(f.time.snapshot).ticks).toBe(777)
    expect(f.markSessionDirty).toHaveBeenCalledTimes(1)
  })
  it('spawns passive mobs at offsets from the player', async () => {
    const f = await fixture(true)
    const pose = Effect.runSync(f.world.player.pose)
    for (const kind of ['cow', 'sheep']) expect(await f.dispatch('spawn', { kind, x: 1, y: 0, z: -2 })).toMatchObject({ _tag: 'Success' })
    expect(f.frameBoundary).toHaveBeenCalledTimes(2)
    expect(f.markSessionDirty).toHaveBeenCalledTimes(2)
    expect(f.renderPlayerUi).not.toHaveBeenCalled()
    const entities = Effect.runSync(f.world.entities.snapshot).entities
    expect(entities.map((entity) => entity.kind)).toEqual(['cow', 'sheep'])
    for (const entity of entities) expect(entity.healthPoints).toBe(10)
    for (const entity of entities) expect(entity.feetPosition).toEqual({ x: pose.feetPosition.x + 1, y: pose.feetPosition.y, z: pose.feetPosition.z - 2 })
    expect(await f.dispatch('spawn', { kind: 'zombie', x: 0, y: 0, z: 0 })).toMatchObject({ _tag: 'Failure' })
    expect(Effect.runSync(f.world.entities.snapshot).entities).toHaveLength(2)
  })
})

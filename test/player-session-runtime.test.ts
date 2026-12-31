import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Effect, Result, Schema } from 'effect'
import { PositionAxis, position } from '@nerima-games/mc-kernel'
import { decodeRenderEntities, resolveEntityModel } from '@nerima-games/mc-render'
import { VehicleSchema } from '@nerima-games/mc-sim'
import { hostileMobSnapshot, STEADY_ENDERMAN } from '@nerima-games/mx-gameplay'
import { createHostHotDispose } from '../apps/web/entrypoints/host-boot'
import { ItemDropEntityState, LivingEntityState, PlayerName, PrimedTntEntityState, WorldId } from '@nerima-games/mx-multiplayer'
import {
  createPlayerSessionRuntime,
  installPlayerLifecycle,
  type PlayerLifecycleContext,
  type PlayerSessionRuntimeContext,
} from '../apps/web/player-session-runtime'

vi.mock('../apps/web/session-persistence', () => ({ SESSION_FORMAT_VERSION: 3 }))

const point = (x: number, y: number, z: number) => position(PositionAxis(x), PositionAxis(y), PositionAxis(z))

const sessionContext = (overrides: Partial<PlayerSessionRuntimeContext> = {}): PlayerSessionRuntimeContext => ({
  getCurrentDimension: () => 'overworld',
  getLocalEntities: () => [],
  getAuthoritativeEntities: () => [],
  getProjectileEntities: () => [],
  getExperienceOrbEntities: () => [],
  getEyeOfEnderEntities: () => [],
  getWitherEntities: () => [],
  getEndCrystalEntities: () => [],
  getRemotePlayers: () => [],
  getVillagerResidents: () => [],
  isCurrentChunkLoaded: () => Result.succeed(true),
  readLight: () => Effect.succeed({ _tag: 'ChunkNotLoaded' }),
  getEndDragonPhase: () => 'dead',
  getEndDragonPosition: () => point(0, 64, 0),
  getVehicles: () => [],
  syncEntities: () => Effect.void,
  ...overrides,
})

const lifecycleContext = () => {
  const documentEvents = new EventTarget()
  const windowEvents = new EventTarget()
  let visibilityState: DocumentVisibilityState = 'visible'
  const hotDisposeCallbacks: Array<() => void> = []
  const disposalOrder: Array<string> = []
  const context: PlayerLifecycleContext = {
    document: {
      get visibilityState() { return visibilityState },
      addEventListener: vi.fn<Document['addEventListener']>((
        type: string,
        listener: EventListenerOrEventListenerObject,
        options?: boolean | AddEventListenerOptions,
      ) => documentEvents.addEventListener(type, listener, options)),
      removeEventListener: vi.fn<Document['removeEventListener']>((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) => documentEvents.removeEventListener(type, listener, options)),
    },
    window: {
      setInterval: vi.fn<Window['setInterval']>(() => 1),
      clearInterval: vi.fn(),
      addEventListener: vi.fn<Window['addEventListener']>((
        type: string,
        listener: EventListenerOrEventListenerObject,
        options?: boolean | AddEventListenerOptions,
      ) => windowEvents.addEventListener(type, listener, options)),
      removeEventListener: vi.fn<Window['removeEventListener']>((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) => windowEvents.removeEventListener(type, listener, options)),
    },
    autosaveIntervalMs: 1000,
    requestBackgroundFlush: vi.fn(),
    requestAutomaticFlush: vi.fn(),
    writeJournal: vi.fn<PlayerLifecycleContext['writeJournal']>(() => 'ignored'),
    hasUnsavedChanges: () => false,
    resetTouchInput: vi.fn(),
    getStopBrowserPreview: () => undefined,
    closeFrameBoundary: vi.fn(),
    hasMultiplayer: () => true,
    leaveMultiplayer: vi.fn(),
    pauseMenu: { destroy: vi.fn(() => disposalOrder.push('pause')) },
    settingsView: { dispose: vi.fn(() => disposalOrder.push('settings')) },
    disposeQaSurface: vi.fn(() => disposalOrder.push('qa')),
    disposeFeedback: vi.fn(() => disposalOrder.push('renderer')),
    registerHotDispose: createHostHotDispose({ dispose: (callback) => { hotDisposeCallbacks.push(callback) } }),
  }
  return {
    context,
    documentEvents,
    windowEvents,
    hotDisposeCallbacks,
    disposalOrder,
    hideDocument: () => { visibilityState = 'hidden' },
  }
}

describe('player session runtime', () => {
  it('stops session event handling and autosave after disposal', () => {
    const harness = lifecycleContext()
    const runtime = installPlayerLifecycle(harness.context)
    harness.hideDocument()
    runtime.disposeRuntime()
    harness.documentEvents.dispatchEvent(new Event('visibilitychange'))
    harness.windowEvents.dispatchEvent(new Event('beforeunload', { cancelable: true }))
    harness.windowEvents.dispatchEvent(new Event('blur'))
    harness.windowEvents.dispatchEvent(new Event('pagehide'))
    expect(harness.context.window.clearInterval).toHaveBeenCalledExactlyOnceWith(1)
    expect(harness.context.writeJournal).not.toHaveBeenCalled()
    expect(harness.context.requestBackgroundFlush).not.toHaveBeenCalled()
    expect(harness.context.resetTouchInput).not.toHaveBeenCalled()
    expect(harness.context.closeFrameBoundary).not.toHaveBeenCalled()
  })

  it.each([
    ['written', true, false],
    ['failed', true, true],
    ['failed', false, false],
    ['reserved', true, false],
    ['ignored', true, false],
  ] as const)('asks before unloading only when %s cannot preserve dirty changes', (result, dirty, expected) => {
    const harness = lifecycleContext()
    vi.mocked(harness.context.writeJournal).mockReturnValue(result)
    installPlayerLifecycle({ ...harness.context, hasUnsavedChanges: () => dirty })
    const event = new Event('beforeunload', { cancelable: true })
    harness.windowEvents.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(expected)
    expect(harness.context.writeJournal).toHaveBeenCalledOnce()
  })

  it('writes a journal before flushing when the document becomes hidden', () => {
    const harness = lifecycleContext()
    const order: Array<string> = []
    installPlayerLifecycle({ ...harness.context,
      writeJournal: () => { order.push('journal'); return 'written' },
      requestBackgroundFlush: () => { order.push('flush') },
    })
    harness.hideDocument()
    harness.documentEvents.dispatchEvent(new Event('visibilitychange'))
    expect(order).toEqual(['journal', 'flush'])
  })

  it('projects acquired enderman anger to the renderer and clears it for pending anger', () => {
    const behaviour = hostileMobSnapshot(STEADY_ENDERMAN)
    let stareTicks = 5
    let synced: ReadonlyArray<unknown> = []
    const runtime = createPlayerSessionRuntime(sessionContext({
      getLocalEntities: () => [
        {
          id: 'enderman:1', kind: 'enderman', feetPosition: point(1, 65, 2),
          behaviour: { ...behaviour, endermanAnger: { target: 'test:player', stareTicks, ...(stareTicks === 5 ? { expiresAt: 100 } : {}) } },
        },
        { id: 'enderman:calm', kind: 'enderman', feetPosition: point(2, 65, 2), behaviour },
        { id: 'enderman:unknown', kind: 'enderman', feetPosition: point(3, 65, 2) },
      ],
      syncEntities: (entities) => Effect.sync(() => { synced = entities }),
    }))
    Effect.runSync(runtime.syncRenderedEntities())
    expect(synced[0]).toMatchObject({ id: 'enderman:1', endermanState: { angry: true } })
    expect(Result.isSuccess(decodeRenderEntities(synced))).toBe(true)
    expect(synced[1]).not.toHaveProperty('endermanState')
    expect(synced[2]).not.toHaveProperty('endermanState')
    stareTicks = 4
    Effect.runSync(runtime.syncRenderedEntities())
    expect(synced[0]).not.toHaveProperty('endermanState')
    expect(Result.isSuccess(decodeRenderEntities(synced))).toBe(true)
  })

  it('preserves entity projections and filters residents, peers, and vehicles by dimension', () => {
    const localPosition = point(1, 65, 2)
    const loadedPositions: Array<unknown> = []
    const synced: Array<unknown> = []
    const context = sessionContext({
      getLocalEntities: () => [{ id: 'item:1', kind: 'dropped_item', feetPosition: localPosition }],
      getAuthoritativeEntities: () => [['mob:1', Schema.decodeUnknownSync(LivingEntityState)({
        _tag: 'living', entityId: 'mob:1', entityType: 'zombie', health: 20, maxHealth: 20,
        at: { x: 3, y: 65, z: 4 },
      })]],
      getRemotePlayers: () => ['overworld', 'nether'].map((world) => [world, {
        name: Schema.decodeUnknownSync(PlayerName)(world),
        world: Schema.decodeUnknownSync(WorldId)(world),
        at: { x: 5, y: 65, z: 6 },
        facing: { yawRadians: 0, pitchRadians: 0 },
      }]),
      getVillagerResidents: () => [
        { id: 'villager:loaded', profession: 'farmer', dimension: 'overworld', feetPosition: { x: 7, y: 65, z: 8 } },
        { id: 'villager:unloaded', profession: 'farmer', dimension: 'overworld', feetPosition: { x: 70, y: 65, z: 8 } },
        { id: 'villager:nether', profession: 'farmer', dimension: 'nether', feetPosition: { x: 7, y: 65, z: 8 } },
      ],
      isCurrentChunkLoaded: (value) => { loadedPositions.push(value); return Result.succeed(value.x < 10) },
      getVehicles: () => ['overworld', 'nether'].map((dimension) => Schema.decodeUnknownSync(VehicleSchema)({
        id: `boat:${dimension}`, type: 'boat', dimension,
        position: { x: 9, y: 65, z: 10 }, velocity: { x: 0, y: 0, z: 0 }, yawRadians: 0.5,
      })),
      syncEntities: (entities) => Effect.sync(() => { synced.push(entities) }),
    })
    const runtime = createPlayerSessionRuntime(context)
    const projection = runtime.entityRenderProjection()
    if (Result.isFailure(projection)) throw new Error('entity projection failed')
    const projected = projection.success
    expect(projected).toEqual([
      { id: 'item:1', kind: 'dropped_item', feetPosition: localPosition, category: 'item' },
      { id: 'authoritative:mob:1', kind: 'zombie', feetPosition: { x: 3, y: 65, z: 4 }, category: 'hostile' },
      { id: 'multiplayer:overworld', kind: 'player', feetPosition: { x: 5, y: 65, z: 6 } },
      { id: 'villager:loaded', kind: 'villager', feetPosition: { x: 7, y: 65, z: 8 } },
      { id: 'boat:overworld', kind: 'boat', feetPosition: { x: 9, y: 65, z: 10 }, facingRadians: 0.5 },
    ])
    expect(loadedPositions).toEqual([{ x: 7, y: 65, z: 8 }, { x: 70, y: 65, z: 8 }])
    Effect.runSync(runtime.syncRenderedEntities())
    expect(synced).toEqual([projected])
  })

  it('turns and walks a moving mob toward its model front and holds the walk between ticks', () => {
    let nowMs = 1_000
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => nowMs)
    onTestFinished(() => { clock.mockRestore() })
    let at = point(0, 65, 0)
    let synced: Parameters<PlayerSessionRuntimeContext['syncEntities']>[0] = []
    const runtime = createPlayerSessionRuntime(sessionContext({
      getLocalEntities: () => [
        { id: 'zombie:1', kind: 'zombie', feetPosition: at },
        { id: 'villager:1', kind: 'villager', feetPosition: at },
        { id: 'wolf:1', kind: 'wolf', feetPosition: at },
        { id: 'tnt:1', kind: 'primed_tnt', feetPosition: at },
      ],
      syncEntities: (entities) => Effect.sync(() => { synced = entities }),
    }))
    const sync = () => {
      Effect.runSync(runtime.syncRenderedEntities())
      return synced
    }

    expect(sync()[0]).not.toHaveProperty('animation')
    expect(synced[0]).not.toHaveProperty('facingRadians')

    at = point(1, 65, 0)
    const [zombie, villager, wolf, tnt] = sync()
    expect(zombie).toMatchObject({ facingRadians: -Math.PI / 2, animation: { state: 'walk', phaseRadians: Math.PI } })
    expect(villager).toMatchObject({ facingRadians: -Math.PI / 2 })
    expect(wolf).toMatchObject({ facingRadians: Math.PI / 2 })
    expect(tnt).not.toHaveProperty('animation')
    expect(tnt).not.toHaveProperty('facingRadians')

    // The hold is time, so the number of frames drawn within it changes nothing.
    for (let frame = 0; frame < 100; frame += 1) sync()
    nowMs += 199
    expect(sync()[0]).toHaveProperty('animation')
    nowMs += 1
    expect(sync()[0]).not.toHaveProperty('animation')
    expect(synced[0]).toMatchObject({ facingRadians: -Math.PI / 2 })
  })

  it('syncs each entity with the light of its own cell', () => {
    let synced: Parameters<PlayerSessionRuntimeContext['syncEntities']>[0] = []
    const runtime = createPlayerSessionRuntime(sessionContext({
      getLocalEntities: () => [
        { id: 'zombie:cave', kind: 'zombie', feetPosition: point(1, 20, 2) },
        { id: 'zombie:field', kind: 'zombie', feetPosition: point(3, 65, 4) },
      ],
      readLight: ({ y }) => Effect.succeed({ _tag: 'Light', sky: y > 60 ? 15 : 0, block: 4 }),
      syncEntities: (entities) => Effect.sync(() => { synced = entities }),
    }))
    Effect.runSync(runtime.syncRenderedEntities())
    expect(synced).toMatchObject([
      { id: 'zombie:cave', skyLight: 0, blockLight: 4 },
      { id: 'zombie:field', skyLight: 15, blockLight: 4 },
    ])
  })

  it('resolves host-assigned peer and primed TNT kinds against the render catalog', () => {
    const runtime = createPlayerSessionRuntime(sessionContext({
      getLocalEntities: () => [{ id: 'tnt:local', kind: 'primed_tnt', feetPosition: point(1, 65, 2) }],
      getAuthoritativeEntities: () => [['tnt:authoritative', Schema.decodeUnknownSync(PrimedTntEntityState)({
        _tag: 'primed-tnt', entityId: 'tnt:authoritative', at: { x: 3, y: 65, z: 4 }, burnedSecs: 0, owner: null,
      })]],
      getRemotePlayers: () => [['overworld', {
        name: Schema.decodeUnknownSync(PlayerName)('overworld'),
        world: Schema.decodeUnknownSync(WorldId)('overworld'),
        at: { x: 5, y: 65, z: 6 },
        facing: { yawRadians: 0, pitchRadians: 0 },
      }]],
    }))
    const projection = runtime.entityRenderProjection()
    if (Result.isFailure(projection)) throw new Error('entity projection failed')
    const kinds = projection.success.map((entity) => entity.kind)
    expect(kinds).toEqual(['tnt', 'tnt', 'player'])
    for (const kind of kinds) {
      expect(Result.isSuccess(resolveEntityModel(kind)), `unresolved kind: ${kind}`).toBe(true)
    }
  })

  it('names the item of each dropped stack and omits one the renderer cannot decode', () => {
    const drop = (entityId: string, item: string) => [entityId, Schema.decodeUnknownSync(ItemDropEntityState)({
      _tag: 'item-drop', entityId, at: { x: 3, y: 65, z: 4 }, stack: { item, count: 1 },
    })] as const
    const runtime = createPlayerSessionRuntime(sessionContext({
      getLocalEntities: () => [
        {
          id: 'item:torch',
          kind: 'dropped_item',
          feetPosition: point(1, 65, 2),
          behaviour: { _tag: 'DroppedItem', item: 'torch', count: 2, durability: null },
        },
        { id: 'zombie:1', kind: 'zombie', feetPosition: point(1, 65, 2), behaviour: undefined },
      ],
      getAuthoritativeEntities: () => [drop('drop:known', 'potato'), drop('drop:unknown', 'not_an_item')],
    }))
    const projection = runtime.entityRenderProjection()
    if (Result.isFailure(projection)) throw new Error('entity projection failed')

    expect(projection.success.map(({ id, itemId }) => [id, itemId])).toEqual([
      ['item:torch', 'torch'],
      ['zombie:1', undefined],
      ['authoritative:drop:known', 'potato'],
      ['authoritative:drop:unknown', undefined],
    ])
    expect(projection.success.filter((entity) => 'itemId' in entity)).toHaveLength(2)
    expect(Result.isSuccess(decodeRenderEntities(projection.success))).toBe(true)
  })

  it('normalizes vehicle yaw into the renderer angle range when projecting entities', () => {
    const yaws: ReadonlyArray<readonly [number, number]> = [
      [Math.PI, Math.PI],
      [-Math.PI, -Math.PI],
      [Math.PI + 0.1, -Math.PI + 0.1],
      [-Math.PI - 0.1, Math.PI - 0.1],
      [Math.PI * 2, 0],
      [-Math.PI * 2, 0],
      [-3.2, Math.PI * 2 - 3.2],
      [7.5, 7.5 - Math.PI * 2],
      [1e6, -0.357564167085735],
      [3.6, -2.6831853071795866],
    ]
    const runtime = createPlayerSessionRuntime(sessionContext({
      getVehicles: () => yaws.map(([yawRadians], index) => Schema.decodeUnknownSync(VehicleSchema)({
        id: `boat:yaw-${String(index)}`, type: 'boat', dimension: 'overworld',
        position: { x: 9, y: 65, z: 10 }, velocity: { x: 0, y: 0, z: 0 }, yawRadians,
      })),
    }))
    const projection = runtime.entityRenderProjection()
    if (Result.isFailure(projection)) throw new Error('entity projection failed')
    const projected = projection.success
    expect(projected).toHaveLength(yaws.length)
    projected.forEach((entity, index) => {
      const facing = entity.facingRadians
      if (facing === undefined) throw new Error(`vehicle ${String(index)} lost its facing`)
      expect(facing).toBeGreaterThanOrEqual(-Math.PI)
      expect(facing).toBeLessThanOrEqual(Math.PI)
      expect(facing).toBeCloseTo(yaws[index]![1], 12)
    })
    const decoded = decodeRenderEntities(projected)
    if (Result.isFailure(decoded)) {
      throw new Error(`decodeRenderEntities rejected the projection: ${decoded.failure.message}`)
    }
    expect(decoded.success).toHaveLength(yaws.length)
  })

  it('decodes runtime projectile descriptor ids into render identifiers', () => {
    const runtime = createPlayerSessionRuntime(sessionContext({
      getProjectileEntities: () => [{
        id: 'projectile:arrow-1', kind: 'arrow', category: 'item', feetPosition: { x: 1, y: 65, z: 2 }, facingRadians: 0.25,
      }],
      getExperienceOrbEntities: () => [{
        id: 'mx-gameplay:experience-orb/zombie-1/7/0/0', kind: 'experience_orb', category: 'item', feetPosition: { x: 2, y: 65, z: 3 },
      }],
      getEyeOfEnderEntities: () => [{
        id: 'projectile:eye-1', kind: 'eye_of_ender', category: 'item', feetPosition: { x: 3, y: 66, z: 4 }, facingRadians: 0.5,
      }],
    }))

    expect(runtime.entityRenderProjection()).toEqual(Result.succeed([
      { id: 'projectile:arrow-1', kind: 'arrow', category: 'item', feetPosition: { x: 1, y: 65, z: 2 }, facingRadians: 0.25 },
      { id: 'mx-gameplay:experience-orb/zombie-1/7/0/0', kind: 'experience_orb', category: 'item', feetPosition: { x: 2, y: 65, z: 3 } },
      { id: 'projectile:eye-1', kind: 'eye_of_ender', category: 'item', feetPosition: { x: 3, y: 66, z: 4 }, facingRadians: 0.5 },
    ]))
  })

  it('returns a chunk lookup failure from the entity sync without syncing', () => {
    const failure = { _tag: 'CoordinateConversionFailure', reason: 'block-axis-out-of-range', axis: 'x', kind: 'RangeError' } as const
    const synced: Array<unknown> = []
    const runtime = createPlayerSessionRuntime(sessionContext({
      getVillagerResidents: () => [
        { id: 'villager:far', profession: 'farmer', dimension: 'overworld', feetPosition: { x: 7, y: 65, z: 8 } },
      ],
      isCurrentChunkLoaded: () => Result.fail(failure),
      syncEntities: (entities) => Effect.sync(() => { synced.push(entities) }),
    }))

    expect(Effect.runSync(Effect.result(runtime.syncRenderedEntities()))).toEqual(Result.fail(failure))
    expect(synced).toEqual([])
  })

  it('draws the End crystals it is given', () => {
    const crystal = { id: 'end-crystal:42:0', kind: 'end_crystal', category: 'hostile' as const, feetPosition: { x: 42.5, y: 78, z: 0.5 } }
    const runtime = createPlayerSessionRuntime(sessionContext({
      getCurrentDimension: () => 'end',
      getEndCrystalEntities: () => [crystal],
    }))

    expect(runtime.entityRenderProjection()).toEqual(Result.succeed([crystal]))
  })

  it('retains the live end dragon projection and nearest-villager tie breaking', () => {
    const villagers = [
      { id: 'z', profession: 'farmer' as const, dimension: 'end' as const, feetPosition: { x: 1, y: 64, z: 0 } },
      { id: 'a', profession: 'farmer' as const, dimension: 'end' as const, feetPosition: { x: -1, y: 64, z: 0 } },
    ]
    const runtime = createPlayerSessionRuntime(sessionContext({
      getCurrentDimension: () => 'end',
      getEndDragonPhase: () => 'flying',
      getEndDragonPosition: () => point(10, 70, 10),
      getVillagerResidents: () => villagers,
    }))
    const projection = runtime.entityRenderProjection()
    if (Result.isFailure(projection)) throw new Error('entity projection failed')
    expect(projection.success.at(-1)).toEqual({
      id: 'ender-dragon', kind: 'ender_dragon', category: 'hostile', feetPosition: { x: 10, y: 70, z: 10 },
    })
    expect(runtime.nearestVillagerForTrade({ x: 0, y: 64, z: 0 }, 'end')).toBe(villagers[1])
    expect(runtime.nearestVillagerForTrade({ x: 0, y: 64, z: 0 }, 'overworld')).toBeUndefined()
  })

  it('releases QA before session resources exactly once across dispose and HMR', () => {
    const harness = lifecycleContext()
    const runtime = installPlayerLifecycle(harness.context)
    runtime.disposeRuntime()
    runtime.disposeRuntime()
    for (const callback of harness.hotDisposeCallbacks) callback()
    expect(harness.context.disposeQaSurface).toHaveBeenCalledTimes(1)
    expect(harness.context.disposeFeedback).toHaveBeenCalledTimes(1)
    expect(harness.disposalOrder).toEqual(['qa', 'pause', 'settings', 'renderer'])
    expect(harness.context.leaveMultiplayer).toHaveBeenCalledTimes(1)
  })

  it('retains QA for persisted pagehide and releases it for final pagehide', () => {
    const harness = lifecycleContext()
    installPlayerLifecycle(harness.context)
    const persistedPagehide = new Event('pagehide')
    Object.defineProperty(persistedPagehide, 'persisted', { value: true })
    harness.windowEvents.dispatchEvent(persistedPagehide)
    expect(harness.context.disposeQaSurface).not.toHaveBeenCalled()
    const finalPagehide = new Event('pagehide')
    Object.defineProperty(finalPagehide, 'persisted', { value: false })
    harness.windowEvents.dispatchEvent(finalPagehide)
    harness.windowEvents.dispatchEvent(finalPagehide)
    expect(harness.context.disposeQaSurface).toHaveBeenCalledTimes(1)
    expect(harness.context.leaveMultiplayer).toHaveBeenCalledTimes(1)
    expect(harness.context.requestBackgroundFlush).toHaveBeenCalledTimes(2)
    harness.hideDocument()
    harness.documentEvents.dispatchEvent(new Event('visibilitychange'))
    harness.windowEvents.dispatchEvent(new Event('blur'))
    expect(harness.context.resetTouchInput).not.toHaveBeenCalled()
  })

  it('closes the boundary before releasing runtime resources on pagehide and HMR', () => {
    for (const trigger of ['pagehide', 'hmr'] as const) {
      const harness = lifecycleContext()
      installPlayerLifecycle(harness.context)
      if (trigger === 'pagehide') harness.windowEvents.dispatchEvent(new Event('pagehide'))
      else for (const callback of harness.hotDisposeCallbacks) callback()
      expect(harness.context.closeFrameBoundary).toHaveBeenCalledOnce()
      expect(vi.mocked(harness.context.closeFrameBoundary).mock.invocationCallOrder[0])
        .toBeLessThan(vi.mocked(harness.context.disposeFeedback).mock.invocationCallOrder[0] ?? 0)
    }
  })
})

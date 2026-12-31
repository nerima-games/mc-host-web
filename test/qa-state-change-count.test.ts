import { describe, expect, it, vi } from 'vitest'

vi.mock('../apps/web/session-persistence', async (importOriginal) => ({
  ...await importOriginal<typeof import('../apps/web/session-persistence')>(),
  SESSION_FORMAT_VERSION: 3,
}))

import { Effect, Layer, Result, Schema } from 'effect'
import { BlockId, EntityIdSchema, position, PositionAxis, QaNamespaceNameSchema, QaOperationNameSchema } from '@nerima-games/mc-kernel'
import { composeGame, QA_GLOBAL_KEY } from '@nerima-games/mc-compose'
import { SPAWN_PLAYER_VITALS } from '@nerima-games/mx-gameplay'
import { itemStack } from '@nerima-games/mc-sim'
import { decodeAutopilotObservation } from '../apps/web/autopilot-observation-wire'
import { READ_ONLY_QA } from '../apps/web/qa-read-only'
import { makePerfNamespace } from '../apps/web/qa-perf'
import { makeRedstoneNamespace } from '../apps/web/qa-redstone'
import { makeHitFeedbackNamespace } from '../apps/web/qa-hit-feedback'
import { createHostQaTeardown } from '../apps/web/entrypoints/host-qa'
import { autopilotEntities, installQaDispatch, installQaSurfaceDispatch, makeQaNamespaces, makeQaOperation, makeQaSurface, observeHostAutopilot, type QaDispatchTransport } from '../apps/web/qa-surface'

describe('autopilot observation', () => {
  it('survives the JSON transport with empty slots, visible blocks and entities', async () => {
    const storage = {
      inventory: {
        slots: Array.from({ length: 36 }, (_, index) =>
          index === 1 ? Result.getOrThrow(itemStack('oak_log', 2)) : undefined),
      },
      inventoryDurability: Array.from({ length: 36 }, () => null),
      equipment: { slots: { head: null, chest: null, legs: null, feet: null, offhand: null } },
    }
    const encoded = await Effect.runPromise(observeHostAutopilot({
      simulationElapsedSecs: 1,
      dimension: 'overworld',
      pose: { feetPosition: position(PositionAxis(0.5), PositionAxis(64), PositionAxis(0.5)), yawRadians: 0, pitchRadians: 0 },
      storage: storage as never,
      vitals: SPAWN_PLAYER_VITALS,
      time: { ticks: 0, dayLengthTicks: 24_000 } as never,
      entities: [{ id: EntityIdSchema.make('cow-1'), kind: 'cow' as never, feetPosition: position(PositionAxis(0.5), PositionAxis(64), PositionAxis(2.5)) }],
      getBlock: (at) => Effect.succeed({ _tag: 'Block', block: BlockId(at.x === 0 && at.y === 64 && at.z === 1 ? 1 : 0) }),
    }))
    const decoded = decodeAutopilotObservation(JSON.parse(JSON.stringify(encoded)))
    expect(decoded.tick).toBe(20)
    expect(decoded.storage.inventory.slots).toEqual(storage.inventory.slots)
    expect(decoded.blocks.map(({ position }) => position)).toEqual([{ x: 0, y: 64, z: 1 }])
  })

  it('adds the eyes flying in the current dimension and the living dragon to the roster', () => {
    const at = position(PositionAxis(0.5), PositionAxis(70), PositionAxis(2.5))
    const eye = { position: at, start: at, destination: at, ageSeconds: 0, flightSeconds: 2.5, breaks: false }
    const roster = [{ id: EntityIdSchema.make('cow-1'), kind: 'cow' as never, feetPosition: at }]
    const eyes = [{ ...eye, id: 'here', dimension: 'overworld' }, { ...eye, id: 'there', dimension: 'end' }]
    const ids = (dimension: string, phase: 'circling' | 'dead') =>
      autopilotEntities(dimension, roster, eyes, { phase, feetPosition: at }).map(({ id, kind }) => `${kind} ${id}`)

    expect(ids('overworld', 'circling')).toEqual(['cow cow-1', 'eye_of_ender here'])
    expect(ids('end', 'circling')).toEqual(['cow cow-1', 'eye_of_ender there', 'ender_dragon ender-dragon'])
    expect(ids('end', 'dead')).toEqual(['cow cow-1', 'eye_of_ender there'])
  })
})

describe('QA state change count', () => {
  it('does not count audio.scene observations as state changes', async () => {
    const namespaces = makeQaNamespaces([{
      namespace: 'audio',
      observe: { scene: makeQaOperation('scene', Schema.Null, () => 'day') },
      command: {},
    }])
    const bridge = Effect.runSync(composeGame(namespaces.map((qa) => ({
      name: qa.name, layers: Layer.empty, frameStages: [], qa,
    })))).qaBridge
    const target: { [QA_GLOBAL_KEY]?: QaDispatchTransport } = {}
    const dispose = installQaDispatch(target, bridge)
    const transport = target[QA_GLOBAL_KEY]
    if (transport === undefined) throw new Error('missing transport')
    const result = await transport.dispatch(
      Schema.decodeUnknownSync(QaNamespaceNameSchema)('audio'),
      Schema.decodeUnknownSync(QaOperationNameSchema)('scene'),
      null,
    )
    expect(result).toEqual({ _tag: 'Success', value: 'day' })
    expect(transport.stateChangingQaCommands).toBe(0)
    dispose()
  })

  it('matches the registered observe operations', () => {
    let registered: ReturnType<typeof makeQaNamespaces> = []
    const stop = new Error('captured QA registrations')
    const context: Parameters<typeof makeQaSurface>[0] = {
      makeQaBridge: (namespaces) => {
        registered = namespaces
        throw stop
      },
      get render(): never { throw stop },
      get gameplay(): never { throw stop },
      get persistence() { return { requestFlush: async () => undefined, t1History: () => null } },
      get ui(): never { throw stop },
      get audio(): never { throw stop },
      get lifecycle(): never { throw stop },
    }
    expect(() => makeQaSurface(context)).toThrow(stop)
    const observations = [...registered, ...makePerfNamespace({}, {
      frameStatistics: Effect.die(stop),
      get pose(): never { throw stop },
      distance: () => 0,
      attachment: (): never => { throw stop },
    }, (): never => { throw stop }, {
      graphicsQuality: { preset: (): never => { throw stop }, adaptive: (): never => { throw stop } },
      observePostProcessing: (): never => { throw stop },
    }), ...makeRedstoneNamespace({
      get redstoneRuntime(): never { throw stop },
      get dimension(): never { throw stop },
      atFrameBoundaryEffect: (work) => work,
    }), ...makeHitFeedbackNamespace((): never => { throw stop })].flatMap(({ name, observe }) =>
      Object.keys(observe).map((operation) => `${name}.${operation}`))
    expect(observations.length).toBeGreaterThan(0)
    expect([...READ_ONLY_QA].sort()).toEqual(observations.sort())
  })

  it('counts every non-allowlisted dispatch and leaves reads at zero', async () => {
    const namespaces = makeQaNamespaces([{
      namespace: 'gameplay',
      observe: { snapshot: makeQaOperation('snapshot', Schema.Null, () => 1) },
      command: { damage: makeQaOperation('damage', Schema.Null, () => 2) },
    }])
    const bridge = Effect.runSync(composeGame(namespaces.map((qa) => ({
      name: qa.name, layers: Layer.empty, frameStages: [], qa,
    })))).qaBridge
    const target: { [QA_GLOBAL_KEY]?: QaDispatchTransport } = {}
    const dispose = installQaDispatch(target, bridge)
    const transport = target[QA_GLOBAL_KEY]
    if (transport === undefined) throw new Error('missing transport')
    const ns = Schema.decodeUnknownSync(QaNamespaceNameSchema)('gameplay')
    const op = Schema.decodeUnknownSync(QaOperationNameSchema)
    for (const [operation, expected] of [['snapshot', 0], ['snapshot', 0], ['damage', 1], ['unknown', 2], ['snapshot', 2]] as const) {
      await transport.dispatch(ns, op(operation), null)
      expect(transport.stateChangingQaCommands).toBe(expected)
    }
    const descriptor = Object.getOwnPropertyDescriptor(transport, 'stateChangingQaCommands')
    expect(descriptor?.get).toBeTypeOf('function')
    expect(descriptor).not.toHaveProperty('value')
    expect(descriptor?.set).toBeUndefined()
    expect(() => { (transport as { stateChangingQaCommands: number }).stateChangingQaCommands = 99 }).toThrow(TypeError)
    expect(transport.stateChangingQaCommands).toBe(2)
    dispose()
  })

  it('keeps counting from the transport it replaces', async () => {
    const namespaces = makeQaNamespaces([{
      namespace: 'gameplay',
      observe: {},
      command: { damage: makeQaOperation('damage', Schema.Null, () => 2) },
    }])
    const bridge = Effect.runSync(composeGame(namespaces.map((qa) => ({
      name: qa.name, layers: Layer.empty, frameStages: [], qa,
    })))).qaBridge
    const target: { [QA_GLOBAL_KEY]?: QaDispatchTransport } = {}
    const dispose = installQaDispatch(target, bridge, 3)
    const transport = target[QA_GLOBAL_KEY]
    if (transport === undefined) throw new Error('missing transport')
    expect(transport.stateChangingQaCommands).toBe(3)
    await transport.dispatch(Schema.decodeUnknownSync(QaNamespaceNameSchema)('gameplay'), Schema.decodeUnknownSync(QaOperationNameSchema)('damage'), null)
    expect(transport.stateChangingQaCommands).toBe(4)
    dispose()
  })
})

describe('QA transport hand-over', () => {
  const bridge = () => Effect.runSync(composeGame(makeQaNamespaces([{
    namespace: 'gameplay', observe: {}, command: { damage: makeQaOperation('damage', Schema.Null, () => 2) },
  }]).map((qa) => ({ name: qa.name, layers: Layer.empty, frameStages: [], qa })))).qaBridge

  it('installs the session surface on top of the count of the transport it replaces and registers its teardown', async () => {
    const early = { stateChangingQaCommands: 5 }
    const teardown = createHostQaTeardown(early)
    const target: { [QA_GLOBAL_KEY]?: QaDispatchTransport } = {}
    installQaSurfaceDispatch(target, bridge(), { ...teardown.lifecycle })
    const transport = target[QA_GLOBAL_KEY]
    if (transport === undefined) throw new Error('missing transport')
    expect(transport.stateChangingQaCommands).toBe(5)
    await transport.dispatch(Schema.decodeUnknownSync(QaNamespaceNameSchema)('gameplay'), Schema.decodeUnknownSync(QaOperationNameSchema)('damage'), null)
    expect(transport.stateChangingQaCommands).toBe(6)
    teardown.dispose()
    expect(target[QA_GLOBAL_KEY]).toBeUndefined()
  })

  it('starts from zero when no boot-time transport exists', () => {
    const teardown = createHostQaTeardown()
    const target: { [QA_GLOBAL_KEY]?: QaDispatchTransport } = {}
    installQaSurfaceDispatch(target, bridge(), { ...teardown.lifecycle })
    expect(target[QA_GLOBAL_KEY]?.stateChangingQaCommands).toBe(0)
  })

  it('reads the replaced count when the lifecycle is spread, not when the teardown is created', () => {
    const early = { stateChangingQaCommands: 1 }
    const teardown = createHostQaTeardown(early)
    early.stateChangingQaCommands = 4
    expect({ ...teardown.lifecycle }.initialStateChangingQaCommands).toBe(4)
  })
})

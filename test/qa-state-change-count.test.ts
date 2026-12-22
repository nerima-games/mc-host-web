import { describe, expect, it, vi } from 'vitest'

vi.mock('../apps/web/session-persistence', () => ({ SESSION_FORMAT_VERSION: 3 }))

import { Effect, Layer, Schema } from 'effect'
import { QaNamespaceNameSchema, QaOperationNameSchema } from '@nerima-games/mc-kernel'
import { composeGame, QA_GLOBAL_KEY } from '@nerima-games/mc-compose'
import { READ_ONLY_QA } from '../apps/web/qa-read-only'
import { makePerfNamespace } from '../apps/web/qa-perf'
import { createHostQaTeardown } from '../apps/web/entrypoints/host-qa'
import { installQaDispatch, installQaSurfaceDispatch, makeQaNamespaces, makeQaOperation, makeQaSurface, type QaDispatchTransport } from '../apps/web/qa-surface'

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
      get persistence(): never { throw stop },
      get ui(): never { throw stop },
      get audio(): never { throw stop },
      get lifecycle(): never { throw stop },
    }
    expect(() => makeQaSurface(context)).toThrow(stop)
    const observations = [...registered, ...makePerfNamespace({})].flatMap(({ name, observe }) =>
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

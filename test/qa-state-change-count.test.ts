import { describe, expect, it, vi } from 'vitest'

vi.mock('../apps/web/session-persistence', () => ({ SESSION_FORMAT_VERSION: 3 }))

import { Effect, Layer, Schema } from 'effect'
import { QaNamespaceNameSchema, QaOperationNameSchema } from '@nerima-games/mc-kernel'
import { composeGame, QA_GLOBAL_KEY } from '@nerima-games/mc-compose'
import { READ_ONLY_QA } from '../apps/web/qa-read-only'
import { makePerfNamespace } from '../apps/web/qa-perf'
import { installQaDispatch, makeQaNamespaces, makeQaOperation, makeQaSurface, type QaDispatchTransport } from '../apps/web/qa-surface'

describe('QA state change count', () => {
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

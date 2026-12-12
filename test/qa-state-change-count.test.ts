import { describe, expect, it, vi } from 'vitest'

vi.mock('../apps/web/session-persistence', () => ({ SESSION_FORMAT_VERSION: 3 }))

import { Effect, Layer, Schema } from 'effect'
import { QaNamespaceNameSchema, QaOperationNameSchema } from '@nerima-games/mc-kernel'
import { composeGame, QA_GLOBAL_KEY } from '@nerima-games/mc-compose'
import { installQaDispatch, makeQaNamespaces, makeQaOperation, type QaDispatchTransport } from '../apps/web/qa-surface'

describe('QA state change count', () => {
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
    expect(Object.getOwnPropertyDescriptor(transport, 'stateChangingQaCommands')?.set).toBeUndefined()
    dispose()
  })
})

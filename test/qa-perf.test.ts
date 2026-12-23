import { describe, expect, it } from 'vitest'
import { Effect, Layer, Schema } from 'effect'
import { QaNamespaceNameSchema, QaOperationNameSchema, WorldId } from '@nerima-games/mc-kernel'
import { makeWorldCommitCoordinator } from '@nerima-games/mc-sim'
import { GAMEPLAY_ENTITIES_OWNER_ID, GAMEPLAY_PLAYER_OWNER_ID, GAMEPLAY_PLAYER_STORAGE_OWNER_ID, GAMEPLAY_VITALS_OWNER_ID, gameplayOwnerRegistrations, makeInMemoryWorld, type MobBehaviour } from '@nerima-games/mx-gameplay'
import { composeGame, QA_GLOBAL_KEY } from '@nerima-games/mc-compose'
import { makeOwnerBackedWorld } from '../apps/web/owner-backed-services'
import { makePerfDebugNamespace, makePerfNamespace } from '../apps/web/qa-perf'
import { installQaDispatch, type QaDispatchTransport } from '../apps/web/qa-surface'

const fixture = async (memory: { usedJSHeapSize: number } | undefined, debug: boolean) => {
  const coordinator = await Effect.runPromise(makeWorldCommitCoordinator({ world: WorldId('perf-qa-test'), owners: gameplayOwnerRegistrations() }))
  const base = await Effect.runPromise(makeInMemoryWorld<MobBehaviour>())
  const world = await Effect.runPromise(makeOwnerBackedWorld({ coordinator, world: base, ownerIds: { player: GAMEPLAY_PLAYER_OWNER_ID, playerStorage: GAMEPLAY_PLAYER_STORAGE_OWNER_ID, vitals: GAMEPLAY_VITALS_OWNER_ID, entities: GAMEPLAY_ENTITIES_OWNER_ID } }))
  const source = {
    pose: world.player.pose,
    distance: () => 1,
    attachment: () => ({ observeChunk: (chunk: { cx: number; cz: number }) => Effect.succeed({ state: chunk.cx === 0 ? 'meshed' as const : 'uploaded' as const, visible: true }) }),
  }
  const namespaces = [...makePerfNamespace(memory === undefined ? {} : { memory }, source), ...(debug ? makePerfDebugNamespace({ world, atFrameBoundaryEffect: (work) => work, resetSimState: () => {}, markSessionDirty: () => {} }) : [])]
  const bridge = Effect.runSync(composeGame(namespaces.map((qa) => ({ name: qa.name, layers: Layer.empty, frameStages: [], qa })))).qaBridge
  const target: { [QA_GLOBAL_KEY]?: QaDispatchTransport } = {}
  installQaDispatch(target, bridge)
  const transport = target[QA_GLOBAL_KEY]!
  const dispatch = (namespace: string, operation: string, input: unknown) => transport.dispatch(Schema.decodeUnknownSync(QaNamespaceNameSchema)(namespace), Schema.decodeUnknownSync(QaOperationNameSchema)(operation), input)
  return { world, transport, dispatch }
}

describe('performance QA', () => {
  it('reports heap samples and excludes observations from the command count', async () => {
    const memory = { usedJSHeapSize: 100 }
    const f = await fixture(memory, true)
    memory.usedJSHeapSize = 150
    expect(await f.dispatch('perf', 'memory', null)).toMatchObject({ _tag: 'Success', value: { available: true, startBytes: null, nowBytes: 150, ratio: null } })
    expect(f.transport.stateChangingQaCommands).toBe(0)
    const unsupported = await fixture(undefined, false)
    expect(await unsupported.dispatch('perf', 'memory', null)).toMatchObject({ _tag: 'Success', value: { available: false, startBytes: null, nowBytes: null, ratio: null } })
  })
  it('reports the upload state of every column around the player without counting a command', async () => {
    const f = await fixture(undefined, false)
    const { feetPosition } = await Effect.runPromise(f.world.player.pose)
    const center = { cx: Math.floor(feetPosition.x / 16), cz: Math.floor(feetPosition.z / 16) }
    const result = await f.dispatch('perf', 'columns', null) as { value: { center: unknown; distance: number; columns: Record<string, string> } }
    expect(result.value).toMatchObject({ center, distance: 1 })
    expect(Object.keys(result.value.columns)).toHaveLength(9)
    for (const [key, state] of Object.entries(result.value.columns)) expect(state, key).toBe(key.startsWith('0,') ? 'meshed' : 'uploaded')
    expect(f.transport.stateChangingQaCommands).toBe(0)
  })
  it('moves relative to the current pose and counts every command', async () => {
    const f = await fixture(undefined, true)
    for (const [dx, dz] of [[200, 0], [0, -200], [-200, 200]] as const) {
      const before = await Effect.runPromise(f.world.player.pose)
      const result = await f.dispatch('perf.debug', 'teleport', { dx, dz })
      expect(result).toMatchObject({ _tag: 'Success', value: { ...before, feetPosition: { ...before.feetPosition, x: before.feetPosition.x + dx, z: before.feetPosition.z + dz } } })
      expect(await Effect.runPromise(f.world.player.pose)).toEqual((result as { value: unknown }).value)
    }
    expect(f.transport.stateChangingQaCommands).toBe(3)
    const disabled = await fixture(undefined, false)
    expect(await disabled.dispatch('perf.debug', 'teleport', { dx: 1, dz: 0 })).toMatchObject({ _tag: 'Failure' })
    expect(disabled.transport.stateChangingQaCommands).toBe(1)
  })
})

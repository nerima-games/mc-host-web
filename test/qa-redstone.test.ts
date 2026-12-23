import { BlockAxis, blockPosition, DimensionIdSchema, QaNamespaceNameSchema, QaOperationNameSchema } from '@nerima-games/mc-kernel'
import { composeGame, QA_GLOBAL_KEY } from '@nerima-games/mc-compose'
import { makeRuntimeRedstoneStages, RedstoneWorldRuntime, RedstoneWorldRuntimeLayer } from '@nerima-games/mx-redstone'
import { Context, Effect, Exit, Layer, Schema, Scope } from 'effect'
import { afterEach, describe, expect, it } from 'vitest'
import { makeRedstoneNamespace } from '../apps/web/qa-redstone'
import { installQaDispatch, type QaDispatchTransport } from '../apps/web/qa-surface'

const cell = (x: number, y: number, z: number) => blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))
const dimensionId = Schema.decodeUnknownSync(DimensionIdSchema)

const LEVER = cell(0, 64, 0)
const COMPARATOR = cell(0, 64, 4)
const GAME_TICKS = 8

const scopes: Array<Scope.Closeable> = []
afterEach(async () => {
  for (const scope of scopes.splice(0)) await Effect.runPromise(Scope.close(scope, Exit.void))
})

const fixture = async () => {
  const scope = Effect.runSync(Scope.make())
  scopes.push(scope)
  const context = await Effect.runPromise(Effect.provideService(Layer.build(RedstoneWorldRuntimeLayer), Scope.Scope, scope))
  const redstoneRuntime = Context.get(context, RedstoneWorldRuntime)
  await Effect.runPromise(redstoneRuntime.syncSnapshot({
    dimension: dimensionId('overworld'),
    components: [
      { position: LEVER, kind: 'lever', active: true },
      ...[1, 2, 3].map((x) => ({ position: cell(x, 64, 0), kind: 'wire' as const })),
      { position: COMPARATOR, kind: 'comparator', containerSignal: 7, outputTo: cell(0, 64, 3) },
      { position: cell(8, 64, 8), kind: 'wire' },
    ],
  }))
  const stages = await Effect.runPromise(makeRuntimeRedstoneStages.pipe(Effect.provideService(RedstoneWorldRuntime, redstoneRuntime)))
  for (let tick = 0; tick < GAME_TICKS; tick += 1) {
    for (const stage of stages) await Effect.runPromise(stage.run(0.05 as never) as Effect.Effect<void>)
  }

  const player = { dimension: dimensionId('overworld') }
  let boundaryReads = 0
  const namespaces = makeRedstoneNamespace({
    redstoneRuntime,
    dimension: Effect.sync(() => player.dimension),
    atFrameBoundaryEffect: (work) => Effect.suspend(() => {
      boundaryReads += 1
      return work
    }),
  })
  const bridge = Effect.runSync(composeGame(namespaces.map((qa) => ({ name: qa.name, layers: Layer.empty, frameStages: [], qa })))).qaBridge
  const target: { [QA_GLOBAL_KEY]?: QaDispatchTransport } = {}
  installQaDispatch(target, bridge)
  const transport = target[QA_GLOBAL_KEY]
  if (transport === undefined) throw new Error('missing transport')
  const powerAt = (input: unknown) => transport.dispatch(
    Schema.decodeUnknownSync(QaNamespaceNameSchema)('redstone'),
    Schema.decodeUnknownSync(QaOperationNameSchema)('powerAt'),
    input,
  )
  return { powerAt, player, transport, boundaryReads: () => boundaryReads }
}

describe('redstone.powerAt', () => {
  it.each([
    ['the lever', { x: 0, y: 64, z: 0 }, 15],
    ['the wire beside the lever', { x: 1, y: 64, z: 0 }, 15],
    ['a wire two cells further', { x: 3, y: 64, z: 0 }, 13],
    ['the comparator output', { x: 0, y: 64, z: 4 }, 7],
    ['an unpowered wire', { x: 8, y: 64, z: 8 }, 0],
    ['a cell without a component', { x: 5, y: 64, z: 5 }, null],
  ] as const)('reads %s', async (_name, position, value) => {
    const f = await fixture()
    expect(await f.powerAt(position)).toEqual({ _tag: 'Success', value })
  })

  it('reads at the frame boundary without counting a state change', async () => {
    const f = await fixture()
    await f.powerAt({ x: 1, y: 64, z: 0 })
    expect(f.boundaryReads()).toBe(1)
    expect(f.transport.stateChangingQaCommands).toBe(0)
  })

  it('reads the dimension the player is in now', async () => {
    const f = await fixture()
    f.player.dimension = dimensionId('nether')
    expect(await f.powerAt({ x: 1, y: 64, z: 0 })).toEqual({ _tag: 'Success', value: null })
  })

  it.each([
    ['a fractional coordinate', { x: 1.5, y: 64, z: 0 }],
    ['a missing axis', { x: 1, y: 64 }],
    ['no position', null],
  ] as const)('rejects %s', async (_name, input) => {
    const f = await fixture()
    expect(await f.powerAt(input)).toMatchObject({ _tag: 'Failure' })
    expect(f.boundaryReads()).toBe(0)
  })
})

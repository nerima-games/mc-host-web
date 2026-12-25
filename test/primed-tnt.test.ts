import { assert, describe, it } from '@effect/vitest'
import { BlockAxis, blockIdOf, blockPosition } from '@nerima-games/mc-kernel'
import { DEFAULT_TNT_FUSE_SECS, TNT_REPLICATED_OWNER_ID, TntServiceSnapshotSchema } from '@nerima-games/mc-sim'
import { Effect } from 'effect'
import { litTntRenderDescriptors } from '../apps/web/lit-tnt'
import { makeFireDispenser } from '../apps/web/redstone-dispense'
import { FIXED_TICK_SECS } from '../apps/web/tick/fixed-step-frame'
import { FLOOR_Y, makeArena } from './helpers/gameplay-arena'

const FUSE_TICKS = Math.ceil(DEFAULT_TNT_FUSE_SECS / FIXED_TICK_SECS)

describe('primed TNT through the host wiring', () => {
  it.effect('breaks the floor under TNT a dispenser lit once its fuse has run down', () => Effect.gen(function* () {
    const arena = yield* makeArena('cow', 12)
    const stone = yield* Effect.fromOption(blockIdOf('stone'))
    const air = yield* Effect.fromOption(blockIdOf('air'))
    const underTnt = blockPosition(BlockAxis(9), BlockAxis(FLOOR_Y), BlockAxis(12))
    const observed = Effect.map(
      arena.coordinator.observe(
        TNT_REPLICATED_OWNER_ID,
        TntServiceSnapshotSchema,
        [{ dimension: 'overworld', position: underTnt }],
      ),
      ({ state, blocks }) => ({ fuses: state.tnts.map((tnt) => tnt.state.kind), floor: blocks[0]?.reading }),
    )
    const fire = makeFireDispenser({ coordinator: arena.coordinator, launch: () => undefined })
    yield* fire('PrimeTnt', 'overworld', { x: 8, y: FLOOR_Y + 1, z: 12 }, 'east')

    for (let tick = 0; tick < FUSE_TICKS / 2; tick += 1) yield* arena.tick
    assert.deepStrictEqual(yield* observed, { fuses: ['primed'], floor: { _tag: 'Block', block: stone } })

    for (let tick = 0; tick < FUSE_TICKS; tick += 1) yield* arena.tick
    assert.deepStrictEqual(yield* observed, { fuses: ['detonated'], floor: { _tag: 'Block', block: air } })
  }))

  it.effect('draws lit TNT in its own dimension until it goes off', () => Effect.gen(function* () {
    const arena = yield* makeArena('cow', 12)
    const drawn = litTntRenderDescriptors(arena.coordinator, 'overworld')
    assert.isEmpty(yield* drawn)
    const fire = makeFireDispenser({ coordinator: arena.coordinator, launch: () => undefined })
    yield* fire('PrimeTnt', 'overworld', { x: 8, y: FLOOR_Y + 1, z: 12 }, 'east')

    assert.deepStrictEqual(
      (yield* drawn).map(({ kind, feetPosition }) => ({ kind, feetPosition })),
      [{ kind: 'tnt', feetPosition: { x: 9.5, y: FLOOR_Y + 1, z: 12.5 } }],
    )
    assert.isEmpty(yield* litTntRenderDescriptors(arena.coordinator, 'nether'))

    for (let tick = 0; tick < FUSE_TICKS * 1.5; tick += 1) yield* arena.tick
    assert.isEmpty(yield* drawn)
  }))
})

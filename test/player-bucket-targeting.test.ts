import { describe, expect, it } from 'vitest'
import { Effect, Option } from 'effect'
import { blockIdOf, position, PositionAxis } from '@nerima-games/mc-kernel'
import { createPlayerUiRuntime, type PlayerUiRuntimeContext } from '../apps/web/player-ui-runtime'

type Cell = Readonly<{ block: 'water' | 'lava' | 'stone'; level?: number }>

const id = (name: Cell['block']) => Option.getOrThrow(blockIdOf(name))

/** A player looking along -z at eye height; `cells[0]` is the cell nearest to them. */
const aim = (cells: ReadonlyArray<Cell>) => {
  const cellAt = (at: Readonly<{ x: number; y: number; z: number }>): Cell | undefined =>
    at.x === 0 && at.y === 65 ? cells[-at.z - 1] : undefined
  // Aiming reads the pose and the world only.
  const runtime = createPlayerUiRuntime({
    getPlayerPose: () => Effect.succeed({
      feetPosition: position(PositionAxis(0.5), PositionAxis(64), PositionAxis(0.5)),
      yawRadians: 0,
      pitchRadians: 0,
    }),
    readBlockAt: (at: Parameters<PlayerUiRuntimeContext['readBlockAt']>[0]) => {
      const cell = cellAt(at)
      return Effect.succeed({ _tag: 'Block', block: cell === undefined ? 0 : id(cell.block) })
    },
    readBlockWithStateAt: (at: Parameters<PlayerUiRuntimeContext['readBlockWithStateAt']>[0]) => {
      const cell = cellAt(at)
      return Effect.succeed({
        _tag: 'Block',
        block: cell === undefined ? 0 : id(cell.block),
        ...(cell?.level === undefined ? {} : { state: { level: cell.level } }),
      }) as unknown as ReturnType<PlayerUiRuntimeContext['readBlockWithStateAt']>
    },
  } as unknown as PlayerUiRuntimeContext)
  const hitZ = (target: typeof runtime.bucketTargetedBlock) =>
    Effect.runSync(target())?.position.z
  return { bucket: hitZ(runtime.bucketTargetedBlock), other: hitZ(runtime.targetedBlock) }
}

describe('empty bucket targeting', () => {
  for (const fluid of ['water', 'lava'] as const) {
    it(`aims past flowing and falling ${fluid} at the source behind it`, () => {
      expect(aim([{ block: fluid, level: 2 }, { block: fluid, level: 8 }, { block: fluid }]))
        .toStrictEqual({ bucket: -3, other: -1 })
    })

    it(`takes a ${fluid} source in front at once`, () => {
      expect(aim([{ block: fluid }, { block: 'stone' }])).toStrictEqual({ bucket: -1, other: -1 })
    })

    it(`does not reach a ${fluid} source behind a solid block`, () => {
      expect(aim([{ block: fluid, level: 1 }, { block: 'stone' }, { block: fluid }]))
        .toStrictEqual({ bucket: -2, other: -1 })
    })

    it(`finds nothing when only ${fluid} flows are in reach`, () => {
      expect(aim([{ block: fluid, level: 1 }, { block: fluid, level: 2 }]))
        .toStrictEqual({ bucket: undefined, other: -1 })
    })
  }
})

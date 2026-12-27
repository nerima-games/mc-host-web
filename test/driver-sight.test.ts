import { BlockAxis, blockIdOf, blockPosition } from '@nerima-games/mc-kernel'
import { ReplicatedPlayerPoseSchema, targetBlockFromPlayerPose } from '@nerima-games/mc-sim'
import { Option, Result, Schema } from 'effect'
import { describe, expect, it } from 'vitest'
import { targeted } from '../e2e/drivers/exec/world'

type Cell = readonly [x: number, y: number, z: number]

const REACH = 6

const poseOf = ([x, y, z]: Cell, yawRadians: number, pitchRadians: number) =>
  Schema.decodeUnknownSync(ReplicatedPlayerPoseSchema)({ feetPosition: { dimension: 'overworld', x, y, z }, yawRadians, pitchRadians })

type Pose = ReturnType<typeof poseOf>

const seenByDriver = (pose: Pose, cells: ReadonlyArray<Cell>) => targeted({
  pose,
  blocks: cells.map(([x, y, z]) => ({
    position: blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z)),
    block: Option.getOrThrow(blockIdOf('cobblestone')),
  })),
})

const hitByGame = (pose: Pose, cells: ReadonlyArray<Cell>) => {
  const solid = new Set(cells.map(String))
  const target = Result.getOrThrow(targetBlockFromPlayerPose(pose, REACH, (x, y, z) => solid.has(String([x, y, z]))))
  return Option.getOrUndefined(Option.map(target, ({ position: { x, y, z } }) => String([x, y, z])))
}

/** Where the player of a failed J10 run stood, aiming at the middle of `AIMED` for 30 seconds. */
const failedRun = poseOf([120.55499123815177, 68, -7.347382927035078], -0.4136, -0.7326)
const AIMED: Cell = [121, 67, -10]
const CLIPPED: Cell = [121, 67, -9]

/** From here the level line of sight meets the edge at x = 1, z = 0 exactly; the cells around it are at eye height. */
const EDGE = { x: 0.8697125625961878, z: 0.6112693217025926, yaw: -0.21 }
const towardEdge = (dz: number) => poseOf([EDGE.x, 68, EDGE.z + dz], EDGE.yaw, 0)
const BEHIND: Cell = [1, 69, -1]
const EAST: Cell = [1, 69, 0]
const NORTH: Cell = [0, 69, -1]

describe('the block under the crosshair', () => {
  it.each([
    ['the one whose corner is crossed for 0.0054 blocks', failedRun, [AIMED, CLIPPED], CLIPPED],
    ['the one behind once the clipped one is gone', failedRun, [AIMED], AIMED],
    ['the one to the east when the edge is met exactly', towardEdge(0), [BEHIND, EAST, NORTH], EAST],
    ['not the one to the north when the edge is met exactly', towardEdge(0), [BEHIND, NORTH], BEHIND],
    ['the one behind when the line passes just outside the one to the east', towardEdge(-0.0001), [BEHIND, EAST], BEHIND],
    ['the one behind when the line passes just outside the one to the north', towardEdge(0.0001), [BEHIND, NORTH], BEHIND],
    ['none when the line meets no block', towardEdge(-0.0001), [EAST], undefined],
  ] as const)('is %s, as in the game', (_, pose, cells, expected) => {
    expect(seenByDriver(pose, cells)).toBe(expected?.toString())
    expect(hitByGame(pose, cells)).toBe(expected?.toString())
  })
})

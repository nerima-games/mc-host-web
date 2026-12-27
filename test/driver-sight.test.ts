import { BlockAxis, blockIdOf, blockPosition } from '@nerima-games/mc-kernel'
import { ReplicatedPlayerPoseSchema, targetBlockFromPlayerPose } from '@nerima-games/mc-sim'
import { Option, Result, Schema } from 'effect'
import { describe, expect, it } from 'vitest'
import { placementAim, targeted } from '../e2e/drivers/exec/world'
import { anglesTo } from '../e2e/drivers/navigate'

type Cell = readonly [x: number, y: number, z: number]

const REACH = 6

const poseOf = ([x, y, z]: Cell, yawRadians: number, pitchRadians: number) =>
  Schema.decodeUnknownSync(ReplicatedPlayerPoseSchema)({ feetPosition: { dimension: 'overworld', x, y, z }, yawRadians, pitchRadians })

type Pose = ReturnType<typeof poseOf>

const observed = (pose: Pose, cells: ReadonlyArray<Cell>) => ({
  pose,
  blocks: cells.map(([x, y, z]) => ({
    position: blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z)),
    block: Option.getOrThrow(blockIdOf('cobblestone')),
  })),
})

const hitByGame = (pose: Pose, cells: ReadonlyArray<Cell>) => {
  const solid = new Set(cells.map(String))
  const target = Result.getOrThrow(targetBlockFromPlayerPose(pose, REACH, (x, y, z) => solid.has(String([x, y, z]))))
  return Option.getOrUndefined(Option.map(target, ({ position: at, adjacentPosition: next }) =>
    ({ block: String([at.x, at.y, at.z]), placedAt: String([next.x, next.y, next.z]) })))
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
    expect(targeted(observed(pose, cells))).toBe(expected?.toString())
    expect(hitByGame(pose, cells)?.block).toBe(expected?.toString())
  })
})

/** From here the line to the top of `FLOOR` meets the upper near edge of `NEAR` exactly, at y = 69 and z = -1. */
const EDGE_STANCE = 0.534653465346538
const TARGET = { x: 0, y: 68, z: -4 }
const FLOOR: Cell = [0, 67, -4]
const WALL: Cell = [0, 68, -5]
const NEAR: Cell = [0, 68, -1]
const TOP_OF_FLOOR = { x: 0.5, y: 67.99, z: -3.5 }
const FACE_OF_WALL = { x: 0.5, y: 68.5, z: -4.01 }

describe('where to right click to place a block', () => {
  it.each([
    ['the wall when the line to the floor clips a nearer block', 0.0001, FACE_OF_WALL, WALL, NEAR],
    ['the wall when the line to the floor meets the edge of a nearer block', 0, FACE_OF_WALL, WALL, NEAR],
    ['the floor when the line passes just outside the nearer block', -0.0001, TOP_OF_FLOOR, FLOOR, FLOOR],
  ] as const)('is %s, as in the game', (_, dz, aim, against, underFloorLine) => {
    const cells = [FLOOR, WALL, NEAR]
    const stance = { x: 0.5, y: 68, z: EDGE_STANCE + dz }
    const lookingAt = (point: typeof aim | typeof TOP_OF_FLOOR) => {
      const { yaw, pitch } = anglesTo(stance, point)
      return poseOf([stance.x, stance.y, stance.z], yaw, pitch)
    }
    const chosen = placementAim(observed(lookingAt(TOP_OF_FLOOR), cells), TARGET)
    expect(chosen.x).toBeCloseTo(aim.x)
    expect(chosen.y).toBeCloseTo(aim.y)
    expect(chosen.z).toBeCloseTo(aim.z)
    expect(hitByGame(lookingAt(aim), cells)).toEqual({ block: String(against), placedAt: '0,68,-4' })
    expect(hitByGame(lookingAt(TOP_OF_FLOOR), cells)?.block).toBe(String(underFloorLine))
  })
})

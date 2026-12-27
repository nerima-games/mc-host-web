import type { Point } from '../navigate'

export type Keys = ReadonlyArray<string>

/** A zombie hurts from 1.5 blocks and a creeper burns down from 3. */
export const CLEAR = 3.4
/** How far from the building place a step costs nothing. */
const LEASH = 2
const LEASH_WEIGHT = 2
const DANGER_WEIGHT = 4
/** Under half a second of walking: far enough ahead to see that a way leads past one mob into another. */
const STRIDE = 1.8
/** Looks past the stride, so that the opening of a half built frame does not pass for a way out. */
const SIGHT = 2.7
const SIGHT_STEP = 0.3
const WALL_WEIGHT = 60
const HALF_WIDTH = 0.3

const WAYS: ReadonlyArray<Readonly<{ keys: Keys; forward: number; right: number }>> = [
  { keys: ['KeyS'], forward: -1, right: 0 },
  { keys: ['KeyS', 'KeyD'], forward: -Math.SQRT1_2, right: Math.SQRT1_2 },
  { keys: ['KeyS', 'KeyA'], forward: -Math.SQRT1_2, right: -Math.SQRT1_2 },
  { keys: ['KeyD'], forward: 0, right: 1 },
  { keys: ['KeyA'], forward: 0, right: -1 },
  { keys: ['KeyW', 'KeyD'], forward: Math.SQRT1_2, right: Math.SQRT1_2 },
  { keys: ['KeyW', 'KeyA'], forward: Math.SQRT1_2, right: -Math.SQRT1_2 },
  { keys: ['KeyW'], forward: 1, right: 0 },
]

const distance = (a: Point, b: Point): number => Math.hypot(a.x - b.x, a.z - b.z)

export const columnOf = ({ x, z }: Pick<Point, 'x' | 'z'>): string => `${String(Math.floor(x))},${String(Math.floor(z))}`

/**
 * The keys that keep the player out of every mob's reach and near `stance`. The mobs follow at 2.5
 * blocks a second and the player walks 4.3, so there is always a way round them on open ground.
 * `walls` are the columns nobody can walk through, as `columnOf` names them. `blocked` is the way that was just tried and led nowhere.
 */
export const evade = (here: Point, yaw: number, mobs: ReadonlyArray<Point>, stance: Point, walls: ReadonlySet<string>, blocked: Keys): Keys => {
  const danger = (at: Point): number => mobs.reduce((sum, mob) => sum + Math.max(0, CLEAR - distance(at, mob)) ** 2, 0)
  const cost = ({ forward, right }: (typeof WAYS)[number]): number => {
    // Forward at this yaw is (-sin, -cos), and the player's right is (cos, -sin).
    const at = (metres: number): Point => ({
      x: here.x + metres * (right * Math.cos(yaw) - forward * Math.sin(yaw)),
      y: here.y,
      z: here.z - metres * (right * Math.sin(yaw) + forward * Math.cos(yaw)),
    })
    const free = (metres: number): boolean => {
      const { x, z } = at(metres)
      return [-HALF_WIDTH, HALF_WIDTH].every((dx) => [-HALF_WIDTH, HALF_WIDTH].every((dz) => !walls.has(columnOf({ x: x + dx, z: z + dz }))))
    }
    let ahead = 0
    while (ahead < SIGHT && free(ahead + SIGHT_STEP)) ahead += SIGHT_STEP
    const end = at(STRIDE)
    return DANGER_WEIGHT * (danger(at(STRIDE / 2)) + danger(end)) + LEASH_WEIGHT * Math.max(0, distance(end, stance) - LEASH)
      + WALL_WEIGHT * Math.max(0, SIGHT - ahead)
  }
  return WAYS.filter(({ keys }) => keys.join() !== blocked.join())
    .map((way) => ({ keys: way.keys, cost: cost(way) }))
    .reduce((best, way) => (way.cost < best.cost ? way : best)).keys
}

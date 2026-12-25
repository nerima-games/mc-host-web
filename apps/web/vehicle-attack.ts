import type { ItemType } from '@nerima-games/mc-kernel'
import type { Vehicle } from '@nerima-games/mc-sim'

type Vector = Readonly<{ x: number; y: number; z: number }>

/** The boxes mx-gameplay collides vehicles with. */
const VEHICLE_BOX = {
  boat: { halfWidth: 0.7, height: 0.6 },
  minecart: { halfWidth: 0.45, height: 0.7 },
} as const satisfies Record<Vehicle['type'], { readonly halfWidth: number; readonly height: number }>

export const VEHICLE_ITEM: Readonly<Record<Vehicle['type'], ItemType>> = { boat: 'oak_boat', minecart: 'minecart' }

/** How far along the ray it enters the vehicle's box, or `undefined` when it misses. */
const entryDistance = (origin: Vector, direction: Vector, { type, position }: Vehicle): number | undefined => {
  const { halfWidth, height } = VEHICLE_BOX[type]
  const low = { x: position.x - halfWidth, y: position.y, z: position.z - halfWidth }
  const high = { x: position.x + halfWidth, y: position.y + height, z: position.z + halfWidth }
  let enter = 0
  let leave = Number.POSITIVE_INFINITY
  for (const axis of ['x', 'y', 'z'] as const) {
    if (direction[axis] === 0) {
      if (origin[axis] < low[axis] || origin[axis] > high[axis]) return undefined
      continue
    }
    const first = (low[axis] - origin[axis]) / direction[axis]
    const second = (high[axis] - origin[axis]) / direction[axis]
    enter = Math.max(enter, Math.min(first, second))
    leave = Math.min(leave, Math.max(first, second))
  }
  return enter <= leave ? enter : undefined
}

type Ray = Readonly<{ origin: Vector; direction: Vector; reach: number }>

export const aimedVehicle = (
  vehicles: ReadonlyArray<Vehicle>,
  { origin, direction, reach }: Ray,
): Readonly<{ vehicle: Vehicle; distance: number }> | undefined => {
  let nearest: { readonly vehicle: Vehicle; readonly distance: number } | undefined
  for (const vehicle of vehicles) {
    const distance = entryDistance(origin, direction, vehicle)
    if (distance === undefined || distance > reach) continue
    if (nearest === undefined || distance < nearest.distance) nearest = { vehicle, distance }
  }
  return nearest
}

/** The cells the ray passes through before `distance`, nearest first. */
export const cellsAlong = (
  { origin, direction }: Pick<Ray, 'origin' | 'direction'>,
  distance: number,
): ReadonlyArray<Vector> => {
  const crossings = [0, distance]
  for (const axis of ['x', 'y', 'z'] as const) {
    const end = origin[axis] + direction[axis] * distance
    const last = Math.floor(Math.max(origin[axis], end))
    for (let plane = Math.floor(Math.min(origin[axis], end)) + 1; plane <= last; plane += 1) {
      crossings.push((plane - origin[axis]) / direction[axis])
    }
  }
  crossings.sort((left, right) => left - right)
  const cells: Vector[] = []
  for (const [index, from] of crossings.entries()) {
    const to = crossings[index + 1]
    if (to === undefined || to <= from) continue
    const middle = (from + to) / 2
    cells.push({
      x: Math.floor(origin.x + direction.x * middle),
      y: Math.floor(origin.y + direction.y * middle),
      z: Math.floor(origin.z + direction.z * middle),
    })
  }
  return cells
}

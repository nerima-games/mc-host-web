import type { RenderObservation } from './contract'

export const ringReady = (observation: RenderObservation, x: number, z: number, distance: number): boolean => {
  if (![x, z, distance].every(Number.isInteger) || distance < 0) return false
  for (let cx = x - distance; cx <= x + distance; cx += 1) {
    for (let cz = z - distance; cz <= z + distance; cz += 1) {
      const state = observation.columns[`${cx},${cz}`]
      if (state !== 'uploaded' && state !== 'empty') return false
    }
  }
  return true
}

export type Direction = 'north' | 'south' | 'east' | 'west'
export const movementVerdict = (runs: ReadonlyArray<Partial<Record<Direction, number>>>): 'pass' | 'fail' | 'unmeasurable' => {
  const directions: ReadonlyArray<Direction> = ['north', 'south', 'east', 'west']
  if (runs.length !== 5) return 'unmeasurable'
  const values = runs.flatMap(run => directions.map(direction => run[direction]))
  if (values.some(value => value === undefined || !Number.isFinite(value) || value < 0)) return 'unmeasurable'
  return values.some(value => value! > 5) ? 'fail' : 'pass'
}

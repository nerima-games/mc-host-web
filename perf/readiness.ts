import type { RenderObservation } from './contract'

const ZERO = 0
const ONE = 1
const RUN_COUNT = 5
const MAX_SECONDS = 5
export const ringReady = (observation: RenderObservation, { centerX, centerZ }: { centerX: number; centerZ: number }, distance: number): boolean => {
  if (![centerX, centerZ, distance].every(Number.isInteger) || distance < ZERO) { return false }
  for (let cx = centerX - distance; cx <= centerX + distance; cx += ONE) {
    for (let cz = centerZ - distance; cz <= centerZ + distance; cz += ONE) {
      const state = observation.columns[`${cx},${cz}`]
      if (state !== 'uploaded' && state !== 'empty') { return false }
    }
  }
  return true
}

export type Direction = 'north' | 'south' | 'east' | 'west'
export const movementVerdict = (runs: ReadonlyArray<Partial<Record<Direction, number>>>): 'pass' | 'fail' | 'unmeasurable' => {
  const directions: ReadonlyArray<Direction> = ['north', 'south', 'east', 'west']
  if (runs.length !== RUN_COUNT) { return 'unmeasurable' }
  const values = runs.flatMap(run => directions.map(direction => run[direction]))
  if (values.some(value => typeof value !== 'number' || !Number.isFinite(value) || value < ZERO)) { return 'unmeasurable' }
  if (values.some(value => value! > MAX_SECONDS)) { return 'fail' }
  return 'pass'
}

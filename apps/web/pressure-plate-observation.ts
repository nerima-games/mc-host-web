import { QA_REDSTONE_PLATE, QA_REDSTONE_PLATE_LAMP } from './qa-fixtures'
import type { SessionState } from './session-persistence'

type Dimension = SessionState['dimension']
export type PressurePlateSample = {
  readonly tick: number
  readonly dimension: Dimension
  readonly plate: typeof QA_REDSTONE_PLATE
  readonly lamp: typeof QA_REDSTONE_PLATE_LAMP
  readonly keyD: boolean
  readonly occupied: boolean
  readonly block: number | null
}
export type PressurePlateObservation = {
  active: boolean
  dimension: Dimension | null
  samples: PressurePlateSample[]
  overflow: boolean
  readFailure: boolean
}

export const createPressurePlateObservation = (): PressurePlateObservation =>
  ({ active: false, dimension: null, samples: [], overflow: false, readFailure: false })

export const beginPressurePlateObservation = (observation: PressurePlateObservation, dimension: Dimension): void => {
  observation.active = true
  observation.dimension = dimension
  observation.samples = []
  observation.overflow = false
  observation.readFailure = false
}

export const recordPressurePlateSample = (
  observation: PressurePlateObservation,
  tick: number,
  dimension: Dimension,
  keyD: boolean,
  read: () => { occupied: boolean; block: number | null },
): void => {
  if (!observation.active || observation.dimension !== dimension) return
  if (observation.samples.length >= 1024) { observation.overflow = true; return }
  try {
    const { occupied, block } = read()
    if (block === null) observation.readFailure = true
    observation.samples.push({ tick, dimension, plate: QA_REDSTONE_PLATE, lamp: QA_REDSTONE_PLATE_LAMP, keyD, occupied, block })
  } catch {
    observation.readFailure = true
    observation.samples.push({ tick, dimension, plate: QA_REDSTONE_PLATE, lamp: QA_REDSTONE_PLATE_LAMP, keyD, occupied: false, block: null })
  }
  if (observation.samples.length === 1024) observation.overflow = true
}

export const observedPressurePlateContact = (observation: PressurePlateObservation): boolean =>
  !observation.overflow && !observation.readFailure && observation.dimension !== null &&
  observation.samples.some((sample) => sample.dimension === observation.dimension && sample.keyD && sample.occupied && sample.block === 80 &&
    sample.plate.x === QA_REDSTONE_PLATE.x && sample.plate.y === QA_REDSTONE_PLATE.y && sample.plate.z === QA_REDSTONE_PLATE.z &&
    sample.lamp.x === QA_REDSTONE_PLATE_LAMP.x && sample.lamp.y === QA_REDSTONE_PLATE_LAMP.y && sample.lamp.z === QA_REDSTONE_PLATE_LAMP.z)

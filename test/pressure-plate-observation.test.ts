import { describe, expect, it } from 'vitest'
import {
  beginPressurePlateObservation, createPressurePlateObservation,
  observedPressurePlateContact, recordPressurePlateSample,
} from '../apps/web/pressure-plate-observation'

describe('pressure plate observation', () => {
  it('requires contact and the lit block in the same tick while KeyD is held', () => {
    const observation = createPressurePlateObservation()
    beginPressurePlateObservation(observation, 'overworld')
    recordPressurePlateSample(observation, 1, 'overworld', true, () => ({ occupied: true, block: 79 }))
    recordPressurePlateSample(observation, 2, 'overworld', true, () => ({ occupied: false, block: 80 }))
    recordPressurePlateSample(observation, 3, 'overworld', false, () => ({ occupied: true, block: 80 }))
    expect(observedPressurePlateContact(observation)).toBe(false)
    recordPressurePlateSample(observation, 4, 'overworld', true, () => ({ occupied: true, block: 80 }))
    expect(observedPressurePlateContact(observation)).toBe(true)
    expect(observation.samples.at(-1)).toMatchObject({ tick: 4, dimension: 'overworld', keyD: true, occupied: true, block: 80 })
  })

  it('rejects stale observations and samples from another dimension or coordinates', () => {
    const observation = createPressurePlateObservation()
    beginPressurePlateObservation(observation, 'overworld')
    recordPressurePlateSample(observation, 1, 'overworld', true, () => ({ occupied: true, block: 80 }))
    beginPressurePlateObservation(observation, 'overworld')
    recordPressurePlateSample(observation, 2, 'nether', true, () => ({ occupied: true, block: 80 }))
    expect(observedPressurePlateContact(observation)).toBe(false)
    recordPressurePlateSample(observation, 3, 'overworld', true, () => ({ occupied: true, block: 80 }))
    const sample = observation.samples[0]!
    observation.samples = [{ ...sample, plate: sample.lamp }]
    expect(observedPressurePlateContact(observation)).toBe(false)
    observation.samples = [{ ...sample, lamp: { ...sample.lamp, z: sample.plate.z } }]
    expect(observedPressurePlateContact(observation)).toBe(false)
  })

  it('fails closed on a read failure or a full buffer, even after a matching sample', () => {
    const observation = createPressurePlateObservation()
    beginPressurePlateObservation(observation, 'overworld')
    recordPressurePlateSample(observation, 1, 'overworld', true, () => ({ occupied: true, block: 80 }))
    recordPressurePlateSample(observation, 2, 'overworld', true, () => ({ occupied: true, block: null }))
    expect(observedPressurePlateContact(observation)).toBe(false)
    beginPressurePlateObservation(observation, 'overworld')
    for (let tick = 0; tick < 1024; tick += 1) {
      recordPressurePlateSample(observation, tick, 'overworld', true, () => ({ occupied: true, block: 80 }))
    }
    expect(observation.overflow).toBe(true)
    expect(observedPressurePlateContact(observation)).toBe(false)
  })
})

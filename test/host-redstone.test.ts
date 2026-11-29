import { Option } from 'effect'
import { describe, expect, it } from 'vitest'
import { asBlockPosition, createHostRedstoneState, leverKeyOf } from '../apps/web/entrypoints/host-redstone'

describe('host redstone state', () => {
  it('starts with no bookkeeping when no session is loaded', () => {
    const state = createHostRedstoneState(Option.none())

    expect(state.leverStates.size).toBe(0)
    expect(state.comparatorModes.size).toBe(0)
    expect(state.observerInputs.size).toBe(0)
    expect(state.observerPulses.size).toBe(0)
    expect(state.poweredRails.size).toBe(0)
    expect(state.pressurePlateOccupancy.size).toBe(0)
    expect(state.redstoneLampTransitionLog.size).toBe(0)
  })

  it('keys a lever by dimension and position', () => {
    expect(leverKeyOf({ dimension: 'nether', position: { x: 1, y: -2, z: 3 } })).toBe('["nether",1,-2,3]')
  })

  it('brands block cell coordinates without changing them', () => {
    const cell = asBlockPosition({ x: 4, y: 64, z: -7 })

    expect({ x: cell.x, y: cell.y, z: cell.z }).toEqual({ x: 4, y: 64, z: -7 })
  })
})

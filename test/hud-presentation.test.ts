import { describe, expect, it } from 'vitest'
import { hostHudPresentation } from '../apps/web/hud-presentation'

const base = {
  time: { ticks: 6000, dayLengthTicks: 24000 },
  feetPosition: { x: 1.5, y: 64, z: -3.25 },
  effects: [],
  vitals: { healthPoints: 10, lastDamageCause: undefined },
} satisfies Parameters<typeof hostHudPresentation>[0]

describe('hostHudPresentation', () => {
  it('carries the clock and the feet position', () => {
    expect(hostHudPresentation(base)).toMatchObject({
      time: { ticks: 6000, dayLengthTicks: 24000 },
      position: { xCoordinate: 1.5, yCoordinate: 64, zCoordinate: -3.25 },
    })
  })

  it('classifies effects by whether the kernel marks them beneficial', () => {
    const snapshot = hostHudPresentation({
      ...base,
      effects: [{ type: 'speed', remainingSecs: 30 }, { type: 'poison', remainingSecs: 5 }],
    })
    expect(snapshot.statusEffects).toEqual([
      { category: 'positive', remainingSecs: 30 },
      { category: 'negative', remainingSecs: 5 },
    ])
  })

  it('omits an effect that has run out', () => {
    expect(hostHudPresentation({ ...base, effects: [{ type: 'speed', remainingSecs: 0 }] }).statusEffects).toEqual([])
  })

  it('names the death cause only at zero health', () => {
    expect(hostHudPresentation({ ...base, vitals: { healthPoints: 4, lastDamageCause: 'lava' } }).deathCause).toBeUndefined()
    expect(hostHudPresentation({ ...base, vitals: { healthPoints: 0, lastDamageCause: 'lava' } }).deathCause).toBe('lava')
    expect(hostHudPresentation({ ...base, vitals: { healthPoints: 0, lastDamageCause: undefined } }).deathCause).toBeUndefined()
  })

  it('shows a death cause outside the mx-ui list as generic', () => {
    expect(hostHudPresentation({ ...base, vitals: { healthPoints: 0, lastDamageCause: 'magic' } }).deathCause).toBe('generic')
  })

  it('rejects a clock mx-ui cannot draw', () => {
    expect(() => hostHudPresentation({ ...base, time: { ticks: 1, dayLengthTicks: 3 } })).toThrow()
  })
})

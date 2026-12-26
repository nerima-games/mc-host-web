import { hudViewModel } from '@nerima-games/mx-ui'
import { INITIAL_TIME_STATE, isNight } from '@nerima-games/mc-sim'
import { describe, expect, it } from 'vitest'
import { hostHudPresentation } from '../apps/web/hud-presentation'

const base = {
  time: { ticks: 6000, dayLengthTicks: 24000 },
  feetPosition: { x: 1.5, y: 64, z: -3.25 },
  effects: [],
  vitals: { healthPoints: 10, lastDamageCause: undefined },
} satisfies Parameters<typeof hostHudPresentation>[0]

describe('hostHudPresentation', () => {
  it('rounds positive absorption up only for presentation and omits zero', () => {
    expect(hostHudPresentation({ ...base, absorptionHealthPoints: 0 }).absorptionPoints).toBeUndefined()
    expect(hostHudPresentation({ ...base, absorptionHealthPoints: 0.01 }).absorptionPoints).toBe(1)
    expect(hostHudPresentation({ ...base, absorptionHealthPoints: 3.25 }).absorptionPoints).toBe(4)
  })

  it('carries the shifted clock and the feet position', () => {
    expect(hostHudPresentation(base)).toMatchObject({
      time: { ticks: 1200, dayLengthTicks: 24000 },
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

  describe('day phase against mc-sim', () => {
    const vitals = {
      healthPoints: 20,
      maxHealthPoints: 20,
      hungerPoints: 20,
      maxHungerPoints: 20,
      saturation: 5,
      exhaustion: 0,
      foodTimerSecs: 0,
      totalExperience: 0,
      lastDamageCause: undefined,
    } as unknown as Parameters<typeof hudViewModel>[0]
    const cue = (ticks: number, dayLengthTicks: number) =>
      hudViewModel(vitals, [], {
        selectedHotbarSlot: 0,
        presentation: hostHudPresentation({ ...base, time: { ticks, dayLengthTicks } }),
      }).presentation
    const TICKS_PER_SECOND = 20

    it.each([2400, 6000, 12000, 24000])(
      'starts the sunset warning at least 30 s before isNight begins (day of %i ticks)',
      (dayLengthTicks) => {
        const nightStart = dayLengthTicks * 0.75
        let firstWarning: number | undefined
        for (let t = 0; t < dayLengthTicks; t++) {
          if (cue(t, dayLengthTicks)?.sunsetWarning === true) {
            firstWarning = t
            break
          }
        }
        expect(firstWarning).toBeDefined()
        expect(nightStart - (firstWarning ?? 0)).toBeGreaterThanOrEqual(30 * TICKS_PER_SECOND)
        expect(isNight({ ...INITIAL_TIME_STATE, ticks: nightStart + 1, dayLengthTicks })).toBe(true)
        expect(isNight({ ...INITIAL_TIME_STATE, ticks: nightStart, dayLengthTicks })).toBe(false)
      },
    )

    it('lasts 45 s before isNight for the default 1200 s day', () => {
      const L = 24000
      const warned = (t: number) => cue(t, L)?.sunsetWarning === true
      expect(warned(0.75 * L - 45 * TICKS_PER_SECOND)).toBe(true)
      expect(warned(0.75 * L - 45 * TICKS_PER_SECOND - 1)).toBe(false)
    })

    it('maps the mx-ui cue boundaries with the night-start alignment', () => {
      const L = 24000
      expect(cue(0.65 * L - 1, L)?.timeLabel).toBe('hud.time.day')
      expect(cue(0.65 * L, L)?.timeLabel).toBe('hud.time.dusk')
      expect(cue(0.75 * L, L)?.timeLabel).toBe('hud.time.night')
      expect(cue(0.15 * L - 1, L)?.timeLabel).toBe('hud.time.night')
      expect(cue(0.15 * L, L)?.timeLabel).toBe('hud.time.day')
      expect(isNight({ ...INITIAL_TIME_STATE, ticks: 0.15 * L, dayLengthTicks: L })).toBe(true)
    })

    it('shows the night label while mc-sim reports night, away from the phase edges', () => {
      const L = 24000
      expect(cue(0, L)?.timeLabel).toBe('hud.time.night')
      expect(cue(0.1 * L, L)?.timeLabel).toBe('hud.time.night')
      expect(cue(0.5 * L, L)?.timeLabel).toBe('hud.time.day')
      expect(cue(0.73 * L, L)?.timeLabel).toBe('hud.time.dusk')
      expect(cue(0.85 * L, L)?.timeLabel).toBe('hud.time.night')
    })

    it('wraps a tick earlier than the shift into the previous day', () => {
      expect(hostHudPresentation({ ...base, time: { ticks: 0, dayLengthTicks: 24000 } }).time?.ticks).toBe(19200)
    })
  })
})

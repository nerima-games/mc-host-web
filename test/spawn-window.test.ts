import { describe, expect, it } from 'vitest'

import { secondsUntilHostileSpawns } from '../apps/web/spawn-window'

describe('secondsUntilHostileSpawns', () => {
  it.each([
    [0.3, 300],
    [0.55, 0],
    [0.95, 0],
    [0.96, 708],
    [0, 660],
  ])('from time of day %d is %d seconds on a 1200-second day', (timeOfDay, seconds) => {
    expect(secondsUntilHostileSpawns(timeOfDay, 1200)).toBeCloseTo(seconds, 6)
  })
})

import { describe, expect, it } from 'vitest'

import { isHostDealtDamage } from '../apps/web/damage-status-effects'

describe('isHostDealtDamage', () => {
  it.each([
    ['projectile', true],
    ['fall', true],
    ['void', true],
    ['suffocation', true],
    ['mob', false],
    ['explosion', false],
  ] as const)('answers for %s: %s', (cause, hostDealt) => {
    expect(isHostDealtDamage(cause)).toBe(hostDealt)
  })
})

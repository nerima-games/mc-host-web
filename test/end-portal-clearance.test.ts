import { describe, expect, it } from '@effect/vitest'

import { endPortalClearance } from '../apps/web/end-portal-clearance'

describe('End portal clearance', () => {
  it('covers the portal and aiming corridor above the floor without duplicate cells', () => {
    const cells = endPortalClearance()
    const keys = new Set(cells.map(({ x, y, z }) => `${x},${y},${z}`))
    expect(keys.size).toBe(cells.length)
    expect(keys.has('-2,65,-2')).toBe(true)
    expect(keys.has('2,76,2')).toBe(true)
    expect(keys.has('0,66,3')).toBe(false)
    expect(keys.has('0,64,0')).toBe(false)
    expect(keys.has('3,65,0')).toBe(false)
    expect(keys.has('0,77,0')).toBe(false)
  })
})

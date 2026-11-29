import { Option } from 'effect'
import { describe, expect, it } from 'vitest'
import { createPortalStates, portalKeyOf } from '../apps/web/entrypoints/host-game-events'

describe('portal ledger', () => {
  it('keys a portal by dimension and position', () => {
    expect(portalKeyOf({ dimension: 'end', position: { x: -1, y: 64, z: 8 } })).toBe('["end",-1,64,8]')
  })

  it('starts empty when no session is loaded', () => {
    expect(createPortalStates(Option.none()).size).toBe(0)
  })
})

import { describe, expect, it } from 'vitest'

import { SCREEN_CATALOG } from '../e2e/screens/catalog'

const WORLD_DRAWN = new Set(['S32/map', 'S32/compass', 'S32/clock', 'S32/spyglass', 'S34/love'])
// mx-ui 0.15.0 writes data-screen-state for only some of these screens, or none, so the catalog names their root.
const ATTRIBUTE_MISMATCH_SCREENS = new Set(['S02', 'S03', 'S04', 'S05', 'S06', 'S11', 'S13', 'S20', 'S25', 'S28'])

const keyOf = (entry: (typeof SCREEN_CATALOG)[number]): string => `${entry.screen}/${entry.state}`

describe('screen catalog', () => {
  it.each(['fall', 'drown'])('registers the S11 %s capture with its board state', (cause) => {
    const entry = SCREEN_CATALOG.find((candidate) => candidate.screen === 'S11' && candidate.state === cause)
    expect(entry).toMatchObject({
      board: { tweaks: { cause } },
      root: '#hud-root [data-mx-ui="death"]',
      world: 'hidden',
    })
  })

  it('captures the first steps guide', () => {
    expect(SCREEN_CATALOG.find((entry) => keyOf(entry) === 'S05/default')).toMatchObject({
      root: '[data-mx-ui="S05"]',
      board: { png: 'docs/ux/design/png/S05-FirstSteps.png' },
    })
  })

  it('names each screen state once', () => {
    const keys = SCREEN_CATALOG.map(keyOf)
    expect(keys.length).toBeGreaterThan(0)
    expect(new Set(keys).size).toBe(keys.length)
  })

  it.each(SCREEN_CATALOG.map((entry) => [keyOf(entry), entry] as const))('%s points at the board and specification of its own screen', (_key, entry) => {
    expect(entry.screen).toMatch(/^S\d{2}$/u)
    expect(entry.board.png.startsWith(`docs/ux/design/png/${entry.screen}-`)).toBe(true)
    expect(entry.spec).toMatch(new RegExp(`^docs/ux/\\d{2}-[a-z-]+\\.md#${entry.screen}$`, 'u'))
  })

  it('uses a touch context only for the touch controls', () => {
    expect(SCREEN_CATALOG.filter((entry) => entry.touch === true).every((entry) => entry.screen === 'S29')).toBe(true)
  })

  it('gives each screen whose attributes do not match its registry name an explicit root', () => {
    expect(SCREEN_CATALOG.filter((entry) => ATTRIBUTE_MISMATCH_SCREENS.has(entry.screen) && entry.root === undefined).map(keyOf)).toEqual([])
  })

  it('shows the world only where WebGL draws the subject', () => {
    expect(SCREEN_CATALOG.filter((entry) => entry.world === 'shown').map(keyOf).filter((key) => !WORLD_DRAWN.has(key))).toEqual([])
  })
})

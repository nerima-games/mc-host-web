import { describe, expect, it } from 'vitest'

import { deathMarkerFor, type DeathSite } from '../apps/web/death-marker'

const site: DeathSite = { dimension: 'overworld', position: { x: 0, z: -10 }, dropIds: new Set(['a', 'b']) }
const player = { dimension: 'overworld', position: { x: 0, z: 0 }, yawRadians: 0, alive: true }
const present = new Set(['b'])

describe('deathMarkerFor', () => {
  it.each([
    ['ahead', 0, 0],
    ['to the right', Math.PI / 2, Math.PI / 2],
    ['to the left', -Math.PI / 2, -Math.PI / 2],
  ])('reports a site %s of the player', (_direction, yawRadians, bearing) => {
    const marker = deathMarkerFor(site, { ...player, yawRadians }, present)

    expect(marker?.distance).toBe(10)
    expect(marker?.bearing).toBeCloseTo(bearing, 6)
  })

  it.each([
    ['no death', undefined, player, present],
    ['the player dead', site, { ...player, alive: false }, present],
    ['another dimension', site, { ...player, dimension: 'nether' }, present],
    ['every drop gone', site, player, new Set(['c'])],
  ])('shows nothing with %s', (_case, deathSite, reader, entities) => {
    expect(deathMarkerFor(deathSite, reader, entities)).toBeUndefined()
  })
})

import { describe, expect, it } from 'vitest'

import { deathMarkerFor, followDeathDropMerges, type DeathSite } from '../apps/web/death-marker'

const site: DeathSite = { dimension: 'overworld', position: { x: 0, z: -10 }, dropIds: new Set(['a', 'b']) }
const player = { dimension: 'overworld', position: { x: 0, z: 0 }, yawRadians: 0, alive: true }
const present = new Set(['b'])

describe('deathMarkerFor', () => {
  it('follows full and partial merges until all resulting drops disappear', () => {
    const death: DeathSite = { ...site, dropIds: new Set(['death']) }
    const partial = followDeathDropMerges(death, [{ sourceId: 'death', targetId: 'old', sourceRemaining: true }])
    expect(partial?.dropIds).toEqual(new Set(['death', 'old']))
    const chained = followDeathDropMerges(partial, [
      { sourceId: 'death', targetId: 'old2', sourceRemaining: false },
      { sourceId: 'old', targetId: 'old3', sourceRemaining: false },
    ])
    expect(chained?.dropIds).toEqual(new Set(['old2', 'old3']))
    expect(deathMarkerFor(chained, player, new Set(['old2']))).toBeDefined()
    expect(deathMarkerFor(chained, player, new Set())).toBeUndefined()
  })

  it('ignores unrelated merges and hides the marker after pickup or despawn', () => {
    const death: DeathSite = { ...site, dropIds: new Set(['death']) }
    const followed = followDeathDropMerges(death, [
      { sourceId: 'unrelated', targetId: 'old', sourceRemaining: false },
      { sourceId: 'death', targetId: 'merged', sourceRemaining: false },
    ])
    expect(followed?.dropIds).toEqual(new Set(['merged']))
    expect(deathMarkerFor(followed, player, new Set(['merged']))).toBeDefined()
    expect(deathMarkerFor(followed, player, new Set(['old']))).toBeUndefined()
    expect(followDeathDropMerges(undefined, [])).toBeUndefined()
  })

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

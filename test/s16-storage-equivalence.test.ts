import { describe, expect, it } from 'vitest'

import { s16StorageViolations, type S16StorageSnapshot } from '../e2e/catalog/exec/s16-storage-equivalence'

const snapshot = (
  sand: number,
  dead = false,
  entities: S16StorageSnapshot['entities'] = [],
): S16StorageSnapshot => ({
  dead,
  inventory: {
    slots: sand === 0 ? [] : [{ item: 'sand', count: sand }],
    equipment: [],
  },
  containerStorage: [],
  entities,
})

const storageValue = (sand: number): string =>
  JSON.stringify([sand === 0 ? [] : [{ item: 'sand', count: sand }], [], []])

describe('s16StorageViolations', () => {
  it('reports sand missing from the first loaded read', () => {
    const violations = s16StorageViolations(snapshot(4), snapshot(3), snapshot(4), 'after first read')

    expect(violations).toEqual([
      'reload changed the initial inventory or containers: ' + storageValue(4) + ' -> ' + storageValue(3),
    ])
  })

  it('reports sand missing from a later restored read', () => {
    const violations = s16StorageViolations(snapshot(4), snapshot(4), snapshot(3), 'after first read')

    expect(violations).toEqual([
      'reload changed the inventory or containers: ' + storageValue(4) + ' -> ' + storageValue(3) + ' (after first read)',
    ])
  })

  it('reports a missing item from the inventory and ground total after death', () => {
    const violations = s16StorageViolations(
      snapshot(4),
      snapshot(4),
      snapshot(0, true, [{ item: 'sand', count: 3 }]),
      'after death',
    )

    expect(violations).toEqual([
      'reload changed the inventory or ground items: ' +
        JSON.stringify([['sand', 4]]) +
        ' -> ' +
        JSON.stringify([['sand', 3]]) +
        ' (after death)',
    ])
  })
})

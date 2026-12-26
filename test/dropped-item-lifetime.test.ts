import { describe, expect, it } from 'vitest'

import {
  createDroppedItemLifetimeTracker,
  DROPPED_ITEM_LIFETIME_SECS,
} from '../apps/web/dropped-item-lifetime'

const drop = { entityId: 'drop', item: 'dirt', count: 1 }

describe('dropped item lifetime', () => {
  it('expires an item after 300 cumulative active seconds', () => {
    const tracker = createDroppedItemLifetimeTracker()

    expect(tracker.advance('overworld', 299, [drop])).toStrictEqual([])
    expect(tracker.advance('overworld', 1, [drop])).toStrictEqual(['drop'])
  })

  it('does not advance a dimension while another dimension is active', () => {
    const tracker = createDroppedItemLifetimeTracker()

    expect(tracker.advance('overworld', 299, [drop])).toStrictEqual([])
    expect(tracker.advance('the_nether', DROPPED_ITEM_LIFETIME_SECS, [drop])).toStrictEqual([
      'drop',
    ])
    expect(tracker.advance('overworld', 1, [drop])).toStrictEqual(['drop'])
  })

  it('forgets removed entities instead of carrying their age to a reused id', () => {
    const tracker = createDroppedItemLifetimeTracker(10)

    expect(tracker.advance('overworld', 9, [drop])).toStrictEqual([])
    expect(tracker.advance('overworld', 1, [])).toStrictEqual([])
    expect(tracker.advance('overworld', 1, [drop])).toStrictEqual([])
  })

  it('restores and exposes elapsed time for session persistence', () => {
    const tracker = createDroppedItemLifetimeTracker(10)

    tracker.restore('overworld', [{ entityId: 'drop', elapsedSecs: 8 }])

    expect(tracker.elapsed('overworld', 'drop')).toBe(8)
    expect(tracker.advance('overworld', 2, [drop])).toStrictEqual(['drop'])
  })

  it('gives a merged stack the age of its youngest items', () => {
    const tracker = createDroppedItemLifetimeTracker(10)
    const old = { entityId: 'old', item: 'dirt', count: 1 }

    tracker.advance('overworld', 6, [old])
    tracker.advance('overworld', 3, [old, { entityId: 'young', item: 'dirt', count: 63 }])

    expect(tracker.advance('overworld', 1, [{ ...old, count: 64 }])).toStrictEqual([])
    expect(tracker.elapsed('overworld', 'old')).toBe(4)
  })

  it('restarts the age of a stack that absorbed an item dropped since the last advance', () => {
    const tracker = createDroppedItemLifetimeTracker(10)

    tracker.advance('overworld', 9, [drop])

    expect(tracker.advance('overworld', 1, [{ ...drop, count: 2 }])).toStrictEqual([])
    expect(tracker.elapsed('overworld', 'drop')).toBe(1)
  })

  it('keeps the age of a stack when another item is picked up or part of it is', () => {
    const tracker = createDroppedItemLifetimeTracker(10)
    const stack = { ...drop, count: 5 }

    tracker.advance('overworld', 9, [stack])
    tracker.advance('overworld', 0.5, [stack, { entityId: 'stone', item: 'stone', count: 1 }])

    expect(tracker.advance('overworld', 0.5, [{ ...stack, count: 2 }])).toStrictEqual(['drop'])
  })
})

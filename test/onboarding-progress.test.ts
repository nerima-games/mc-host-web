import { describe, expect, it } from 'vitest'

import { advanceOnboarding, initialOnboarding } from '../apps/web/onboarding-progress'

describe('onboarding progress', () => {
  it('marks a look at 90 degrees and movement at three horizontal blocks', () => {
    const initial = initialOnboarding()
    const almost = advanceOnboarding(initial, { elapsedSecs: 1, lookDegrees: 89, movedBlocks: 2.99, miningSecs: 0, inventoryOpened: false, resumed: false })
    expect(almost.done).toMatchObject({ look: false, move: false })
    const reached = advanceOnboarding(almost, { elapsedSecs: 2, lookDegrees: 1, movedBlocks: 0.01, miningSecs: 0, inventoryOpened: false, resumed: false })
    expect(reached.done).toMatchObject({ look: true, move: true })
  })

  it('marks mining at half a second and the two modal actions when observed', () => {
    const almost = advanceOnboarding(initialOnboarding(), { elapsedSecs: 1, lookDegrees: 0, movedBlocks: 0, miningSecs: 0.49, inventoryOpened: false, resumed: false })
    expect(almost.done).toMatchObject({ mine: false, inventory: false, pause: false })
    const reached = advanceOnboarding(almost, { elapsedSecs: 2, lookDegrees: 0, movedBlocks: 0, miningSecs: 0.01, inventoryOpened: true, resumed: true })
    expect(reached.done).toMatchObject({ mine: true, inventory: true, pause: true })
  })

  it('does not combine mining held on opposite sides of a release', () => {
    const held = advanceOnboarding(initialOnboarding(), { elapsedSecs: 1, lookDegrees: 0, movedBlocks: 0, miningSecs: 0.3, inventoryOpened: false, resumed: false })
    const released = advanceOnboarding(held, { elapsedSecs: 2, lookDegrees: 0, movedBlocks: 0, miningSecs: 0, inventoryOpened: false, resumed: false })
    const heldAgain = advanceOnboarding(released, { elapsedSecs: 3, lookDegrees: 0, movedBlocks: 0, miningSecs: 0.3, inventoryOpened: false, resumed: false })
    expect(heldAgain.done.mine).toBe(false)
  })

  it('highlights unfinished actions at three minutes and collapses 1.5 seconds after completion', () => {
    const initial = initialOnboarding()
    const partial = advanceOnboarding(initial, { elapsedSecs: 179.9, lookDegrees: 90, movedBlocks: 0, miningSecs: 0, inventoryOpened: false, resumed: false })
    expect(partial.overdue).toBe(false)
    const overdue = advanceOnboarding(partial, { elapsedSecs: 180, lookDegrees: 0, movedBlocks: 0, miningSecs: 0, inventoryOpened: false, resumed: false })
    expect(overdue.overdue).toBe(true)
    expect(overdue.done).toMatchObject({ look: true, move: false })
    const complete = advanceOnboarding(overdue, { elapsedSecs: 181, lookDegrees: 0, movedBlocks: 3, miningSecs: 0.5, inventoryOpened: true, resumed: true })
    expect(complete.collapsed).toBe(false)
    const pending = advanceOnboarding(complete, { elapsedSecs: 182.49, lookDegrees: 0, movedBlocks: 0, miningSecs: 0, inventoryOpened: false, resumed: false })
    expect(pending.collapsed).toBe(false)
    const collapsed = advanceOnboarding(pending, { elapsedSecs: 182.5, lookDegrees: 0, movedBlocks: 0, miningSecs: 0, inventoryOpened: false, resumed: false })
    expect(collapsed.collapsed).toBe(true)
  })
})

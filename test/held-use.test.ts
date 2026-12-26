import { describe, expect, it } from 'vitest'

import { advanceHeldUse, type HeldUse, type HeldUseTick } from '../apps/web/held-use'

const TICK: HeldUseTick = { dimension: 'overworld', held: true, triggered: false, spent: false }
const PRESS: HeldUseTick = { ...TICK, triggered: true }
const HOLD = TICK
const SPENT: HeldUseTick = { ...TICK, spent: true }
const RELEASE: HeldUseTick = { ...TICK, held: false }
const inNether = (tick: HeldUseTick): HeldUseTick => ({ ...tick, dimension: 'nether' })

const downAfter = (ticks: ReadonlyArray<HeldUseTick>): ReadonlyArray<boolean> => {
  let current: HeldUse = { dimension: 'overworld', phase: 'up' }
  return ticks.map((tick) => {
    current = advanceHeldUse(current, tick)
    return current.phase === 'down'
  })
}

describe('advanceHeldUse', () => {
  it('reports the button one tick after a press and until it is released', () => {
    expect(downAfter([PRESS, HOLD, HOLD, RELEASE, PRESS, HOLD])).toEqual([false, true, true, false, false, true])
  })

  it('keeps a spent click up until the button is pressed again', () => {
    expect(downAfter([PRESS, SPENT, HOLD, HOLD, RELEASE, PRESS, HOLD]))
      .toEqual([false, false, false, false, false, false, true])
  })

  it('ignores a spent report once the button counts as down', () => {
    expect(downAfter([PRESS, HOLD, SPENT])).toEqual([false, true, true])
  })

  it('starts over when the button is released and pressed within one tick', () => {
    expect(downAfter([PRESS, HOLD, PRESS, HOLD])).toEqual([false, true, false, true])
  })

  it('needs a new press after a screen closes over a held button', () => {
    expect(downAfter([PRESS, RELEASE, HOLD, HOLD])).toEqual([false, false, false, false])
  })

  it('lets go on arrival in another dimension until the button is pressed again', () => {
    expect(downAfter([PRESS, HOLD, inNether(HOLD), HOLD, inNether(RELEASE), inNether(PRESS), inNether(HOLD)]))
      .toEqual([false, true, false, false, false, false, true])
  })

  it('accepts a press that starts on the first tick after travelling', () => {
    expect(downAfter([RELEASE, inNether(PRESS), inNether(HOLD)])).toEqual([false, false, true])
  })
})

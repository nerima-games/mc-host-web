import { NonNegativeTickCount } from '@nerima-games/mc-kernel'
import { Effect } from 'effect'
import { describe, expect, it } from 'vitest'
import { makeHopperCooldowns } from '../apps/web/redstone-hopper'

const tick = (powered = false) => ({ elapsedRedstoneTicks: NonNegativeTickCount(1), powered })

describe('hopper cooldowns', () => {
  it('lets one transfer through every four redstone ticks (eight game ticks)', () => {
    const run = makeHopperCooldowns()
    const transferredAt: Array<number> = []
    for (let at = 0; at < 12; at += 1) {
      Effect.runSync(run('a', tick(), Effect.sync(() => transferredAt.push(at) > 0)))
    }
    expect(transferredAt).toEqual([0, 4, 8])
  })

  it('tries again on the next tick when nothing moved', () => {
    const run = makeHopperCooldowns()
    let attempts = 0
    for (let at = 0; at < 3; at += 1) Effect.runSync(run('a', tick(), Effect.sync(() => { attempts += 1; return false })))
    expect(attempts).toBe(3)
  })

  it('does not transfer while powered, and counts the cooldown down meanwhile', () => {
    const run = makeHopperCooldowns()
    const transferredAt: Array<number> = []
    const poweredAt = new Set([1, 2, 3, 4, 5])
    for (let at = 0; at < 8; at += 1) {
      Effect.runSync(run('a', tick(poweredAt.has(at)), Effect.sync(() => transferredAt.push(at) > 0)))
    }
    expect(transferredAt).toEqual([0, 6])
  })

  it('keeps a cooldown for each hopper', () => {
    const run = makeHopperCooldowns()
    const transferred: Array<string> = []
    for (const key of ['a', 'b', 'a', 'b']) Effect.runSync(run(key, tick(), Effect.sync(() => transferred.push(key) > 0)))
    expect(transferred).toEqual(['a', 'b'])
  })
})

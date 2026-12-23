import { HungerPoints } from '@nerima-games/mc-sim'
import * as gameplay from '@nerima-games/mx-gameplay'
import { Effect } from 'effect'
import { beforeAll, describe, expect, it } from 'vitest'

import { advanceEating, isFoodItem, startEating, type Eating, type EatingTick } from '../apps/web/tick/eating'

describe('eating clock', () => {
  let hungry: EatingTick

  beforeAll(async () => {
    const world = await Effect.runPromise(gameplay.makeGeneratedWorld({
      dimension: 'overworld',
      // Without coordinates the world searches chunks for dry land.
      spawnX: 0.5,
      spawnZ: 0.5,
      chunkSource: () => Effect.die('the eating clock reads no chunk'),
    }))
    hungry = {
      holding: true,
      slotIndex: 0,
      item: 'bread',
      vitals: { ...Effect.runSync(world.vitals.snapshot), hungerPoints: HungerPoints(10) },
      deltaSecs: 0.05,
    }
  })

  const run = (ticks: number, started: Eating | undefined = startEating(0, 'bread')) => {
    const consumed: Array<string> = []
    let eating: Eating | undefined = started
    for (let index = 0; index < ticks; index += 1) {
      const next = advanceEating(eating, hungry)
      eating = next.eating
      if (next.consumed !== undefined) consumed.push(next.consumed)
    }
    return { eating, consumed }
  }

  it('consumes once per 1.6 seconds of holding', () => {
    expect(run(31).consumed).toEqual([])
    expect(run(32)).toEqual({ eating: startEating(0, 'bread'), consumed: ['bread'] })
    expect(run(64).consumed).toEqual(['bread', 'bread'])
  })

  it.each([
    ['the button is released', { holding: false }],
    ['the selected slot changes', { slotIndex: 1 }],
    ['the held item changes', { item: 'apple' }],
    ['the stack runs out', { item: undefined }],
  ] as const)('ends the press when %s', (_name, change) => {
    const { eating } = run(31)

    expect(advanceEating(eating, { ...hungry, ...change })).toEqual({ eating: undefined, consumed: undefined })
  })

  it('ends the press on a full stomach', () => {
    const vitals = { ...hungry.vitals, hungerPoints: hungry.vitals.maxHungerPoints }

    expect(advanceEating(startEating(0, 'bread'), { ...hungry, vitals })).toEqual({ eating: undefined, consumed: undefined })
  })

  it('tells food from other items', () => {
    expect(isFoodItem('bread')).toBe(true)
    expect(isFoodItem('potato')).toBe(true)
    expect(isFoodItem('stone')).toBe(false)
  })
})

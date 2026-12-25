import type { DomainEventBusApi } from '@nerima-games/mc-sim'
import type { DomainEvent } from '@nerima-games/mc-kernel'
import { Effect } from 'effect'
import { describe, expect, it } from 'vitest'

import { createHostLevelUps } from '../apps/web/entrypoints/host-level-ups'

const setup = () => {
  const published: Array<DomainEvent> = []
  const levelUps = createHostLevelUps({
    eventBus: { publish: (event: DomainEvent) => Effect.sync(() => { published.push(event) }) } as unknown as DomainEventBusApi,
    position: Effect.succeed({ dimension: 'nether', x: 1, y: 64, z: 2 }),
    ticksTotal: () => 7,
  })
  return {
    published,
    levels: () => published.map((event) => event._tag === 'LevelUp' ? event.level : event._tag),
    observe: (...levels: ReadonlyArray<number>) => { for (const level of levels) Effect.runSync(levelUps.observe(level)) },
  }
}

describe('host level-ups', () => {
  it('takes the level a world loads with as the one to compare with', () => {
    const f = setup()
    f.observe(30, 30)
    expect(f.published).toEqual([])
    f.observe(31)
    expect(f.published).toEqual([{
      _tag: 'LevelUp', tick: 7, entity: 'player', position: { dimension: 'nether', x: 1, y: 64, z: 2 }, level: 31,
    }])
  })

  it.each([
    { from: 4, to: 6, published: 5 },
    { from: 5, to: 7, published: 7 },
    { from: 9, to: 10, published: 10 },
    { from: 0, to: 68, published: 65 },
  ])('publishes level $published once for a reward that takes level $from to $to', ({ from, to, published }) => {
    const f = setup()
    f.observe(from, to)
    expect(f.levels()).toEqual([published])
  })

  it('publishes nothing for spent or lost levels, and again when they are regained', () => {
    const f = setup()
    f.observe(4, 5, 0)
    expect(f.levels()).toEqual([5])
    f.observe(1, 1)
    expect(f.levels()).toEqual([5, 1])
  })
})

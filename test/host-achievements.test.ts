import { WorldId, type DomainEvent } from '@nerima-games/mc-kernel'
import { GOAL_CATALOG, type GoalStageId } from '@nerima-games/mx-gameplay'
import {
  ACHIEVEMENT_OWNER_REGISTRATION,
  makeStatisticsService,
  makeWorldCommitCoordinator,
  type DomainEventBusApi,
  type Statistics,
} from '@nerima-games/mc-sim'
import { Effect } from 'effect'
import { describe, expect, it, vi } from 'vitest'

import { createHostAchievements } from '../apps/web/entrypoints/host-achievements'

const setup = (saved?: Statistics) => {
  const coordinator = Effect.runSync(makeWorldCommitCoordinator({
    world: WorldId('host-achievements-test'), owners: [ACHIEVEMENT_OWNER_REGISTRATION],
  }))
  const statistics = Effect.runSync(makeStatisticsService(saved))
  const announced: Array<string> = []
  const markDirty = vi.fn()
  const achievements = Effect.runSync(createHostAchievements({
    coordinator,
    statistics,
    eventBus: {
      publish: (event: DomainEvent) => Effect.sync(() => { if (event._tag === 'AchievementUnlocked') announced.push(event.achievement) }),
    } as unknown as DomainEventBusApi,
    ticksTotal: () => 7,
    markDirty,
  }))
  return {
    announced,
    markDirty,
    statistics,
    unlocked: () => Effect.runSync(statistics.snapshot).unlocked,
    observe: (heldItems: ReadonlyArray<string>, stages: ReadonlyArray<string> = []) => Effect.runSync(achievements.observe({
      heldItems: new Set(heldItems),
      completedStages: new Set(stages as ReadonlyArray<GoalStageId>),
    })),
  }
}

describe('host achievements', () => {
  it('records and announces an advancement once, however often it is observed', () => {
    const f = setup()
    f.observe(['dirt'])
    expect(f.announced).toEqual([])
    f.observe(['crafting_table', 'dirt'])
    f.observe(['crafting_table'])
    f.observe([])
    f.observe(['crafting_table'])
    expect(f.announced).toEqual(['minecraft:story/root'])
    expect(f.unlocked()).toEqual(['minecraft:story/root'])
    expect(f.markDirty).toHaveBeenCalledTimes(1)
  })

  it('announces nothing the saved world has already unlocked', () => {
    const f = setup({ counters: { 'blocks.mined': 12 }, unlocked: ['minecraft:story/root'] })
    f.observe(['crafting_table'])
    expect(f.announced).toEqual([])
    f.observe(['crafting_table', 'cobblestone'])
    expect(f.announced).toEqual(['minecraft:story/mine_stone'])
    expect(Effect.runSync(f.statistics.snapshot)).toEqual({
      counters: { 'blocks.mined': 12 }, unlocked: ['minecraft:story/root', 'minecraft:story/mine_stone'],
    })
  })

  it('keeps the counts recorded between two unlocks', () => {
    const f = setup()
    f.observe(['crafting_table'])
    Effect.runSync(f.statistics.record('blocks.mined', 3))
    f.observe(['cobblestone'])
    expect(Effect.runSync(f.statistics.snapshot).counters).toEqual({ 'blocks.mined': 3 })
  })

  it('accepts any piece of iron armor', () => {
    const f = setup()
    f.observe(['iron_boots'])
    f.observe(['iron_helmet'])
    expect(f.announced).toEqual(['minecraft:story/obtain_armor'])
  })

  it.each([
    ['enter-nether', 'minecraft:story/enter_the_nether'],
    ['nether-fortress', 'minecraft:nether/find_fortress'],
    ['stronghold', 'minecraft:story/follow_ender_eye'],
    ['enter-end', 'minecraft:story/enter_the_end'],
    ['defeat-dragon', 'minecraft:end/kill_dragon'],
  ])('unlocks on the goal stage %s, which the catalog has', (stage, achievement) => {
    expect(GOAL_CATALOG.flatMap((goal) => goal.stages).map(({ id }) => id)).toContain(stage)
    const f = setup()
    f.observe([], [stage])
    expect(f.announced).toEqual([achievement])
  })
})

import { AchievementIdSchema, EntityId, SimulationTickSchema, type ItemType } from '@nerima-games/mc-kernel'
import type { GoalStageId } from '@nerima-games/mx-gameplay'
import {
  DomainEventBus,
  makeAchievementService,
  StatisticsService,
  WorldCommitCoordinator,
  type AchievementServiceError,
  type DomainEventBusApi,
  type StatisticsServiceApi,
  type WorldCommitCoordinatorApi,
} from '@nerima-games/mc-sim'
import { Effect, Schema } from 'effect'

type AchievementId = typeof AchievementIdSchema.Type

export type AchievementProgress = Readonly<{
  heldItems: ReadonlySet<string>
  completedStages: ReadonlySet<GoalStageId>
}>

type Rule = Readonly<{ achievement: AchievementId; earned: (progress: AchievementProgress) => boolean }>

const achievementId = Schema.decodeUnknownSync(AchievementIdSchema)
const simulationTick = Schema.decodeUnknownSync(SimulationTickSchema)

const holding = (achievement: typeof AchievementIdSchema.Encoded, ...items: ReadonlyArray<ItemType>): Rule => ({
  achievement: achievementId(achievement),
  earned: ({ heldItems }) => items.some((item) => heldItems.has(item)),
})

const reaching = (achievement: typeof AchievementIdSchema.Encoded, stage: string): Rule => ({
  achievement: achievementId(achievement),
  earned: ({ completedStages }) => completedStages.has(stage as GoalStageId),
})

const RULES: ReadonlyArray<Rule> = [
  holding('minecraft:story/root', 'crafting_table'),
  holding('minecraft:story/mine_stone', 'cobblestone'),
  holding('minecraft:story/upgrade_tools', 'stone_pickaxe'),
  holding('minecraft:story/smelt_iron', 'iron_ingot'),
  holding('minecraft:story/obtain_armor', 'iron_helmet', 'iron_chestplate', 'iron_leggings', 'iron_boots'),
  holding('minecraft:story/lava_bucket', 'lava_bucket'),
  holding('minecraft:story/iron_tools', 'iron_pickaxe'),
  holding('minecraft:story/form_obsidian', 'obsidian'),
  holding('minecraft:story/mine_diamond', 'diamond'),
  holding('minecraft:story/shiny_gear', 'diamond_helmet', 'diamond_chestplate', 'diamond_leggings', 'diamond_boots'),
  reaching('minecraft:story/enter_the_nether', 'enter-nether'),
  reaching('minecraft:nether/find_fortress', 'nether-fortress'),
  holding('minecraft:nether/obtain_blaze_rod', 'blaze_rod'),
  reaching('minecraft:story/follow_ender_eye', 'stronghold'),
  reaching('minecraft:story/enter_the_end', 'enter-end'),
  reaching('minecraft:end/kill_dragon', 'defeat-dragon'),
]

const PLAYER = EntityId('player')

export type HostAchievements = {
  /** Unlocks every advancement `progress` earns that the world has not recorded yet. */
  readonly observe: (progress: AchievementProgress) => Effect.Effect<void, AchievementServiceError>
}

export const createHostAchievements = (deps: Readonly<{
  coordinator: WorldCommitCoordinatorApi
  statistics: StatisticsServiceApi
  eventBus: DomainEventBusApi
  ticksTotal: () => number
  markDirty: () => void
}>): Effect.Effect<HostAchievements> => Effect.gen(function* () {
  const service = yield* makeAchievementService().pipe(
    Effect.provideService(WorldCommitCoordinator, deps.coordinator),
    Effect.provideService(StatisticsService, deps.statistics),
    Effect.provideService(DomainEventBus, deps.eventBus),
  )
  const unlocked = new Set<string>((yield* deps.statistics.snapshot).unlocked)
  return {
    observe: (progress) => Effect.gen(function* () {
      for (const { achievement, earned } of RULES) {
        if (unlocked.has(achievement) || !earned(progress)) continue
        yield* service.unlock({ achievement, player: PLAYER, tick: simulationTick(deps.ticksTotal()) })
        unlocked.add(achievement)
        deps.markDirty()
      }
    }),
  }
})

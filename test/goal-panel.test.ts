import { GOAL_CATALOG, GoalStageId, type GoalId } from '@nerima-games/mx-gameplay'
import { describe, expect, it } from 'vitest'

import { goalPanelModel } from '../apps/web/goal-panel'

const completing = (...stages: ReadonlyArray<string>) => (): ReadonlyArray<GoalStageId> => stages.map((stage) => GoalStageId(stage))
const everyStage = (goal: GoalId): ReadonlyArray<GoalStageId> =>
  GOAL_CATALOG.find((entry) => entry.id === goal)?.stages.map((stage) => stage.id) ?? []

describe('goalPanelModel', () => {
  it('shows the first goal with the log count and the current hint', () => {
    const model = goalPanelModel(completing(), 2, 'ja')

    expect(model?.title).toBe('木のツルハシを作る')
    expect(model?.stages.map((stage) => stage.status)).toEqual(['current', 'pending', 'pending', 'pending', 'pending'])
    expect(model?.stages[0]).toMatchObject({ text: '原木を集める 2/3', hint: '木を長押し' })
  })

  it('keeps the shared last row current until both of its stages are done', () => {
    const model = goalPanelModel(completing('logs', 'planks', 'crafting-table', 'open-crafting-table', 'sticks'), 9, 'en')

    expect(model?.stages.map((stage) => stage.status)).toEqual(['done', 'done', 'done', 'done', 'current'])
    expect(model?.stages[0]?.text).toBe('Collect logs 3/3')
  })

  it('moves on to the next goal', () => {
    const model = goalPanelModel((goal) => goal === 'goal.1' ? everyStage(goal) : [], 0, 'en')

    expect(model?.title).not.toBe('Make a wooden pickaxe')
    expect(model?.stages[0]?.status).toBe('current')
  })

  it('shows nothing once every goal is done', () => {
    expect(goalPanelModel(everyStage, 0, 'en')).toBeUndefined()
  })
})

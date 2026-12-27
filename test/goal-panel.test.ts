import { GOAL_CATALOG, GoalStageId, type GoalId } from '@nerima-games/mx-gameplay'
import { describe, expect, it } from 'vitest'

import { goalPanelModel } from '../apps/web/goal-panel'

const completing = (...stages: ReadonlyArray<string>) => (): ReadonlyArray<GoalStageId> => stages.map((stage) => GoalStageId(stage))
const everyStage = (goal: GoalId): ReadonlyArray<GoalStageId> =>
  GOAL_CATALOG.find((entry) => entry.id === goal)?.stages.map((stage) => stage.id) ?? []

const holding = (items: Readonly<Record<string, number>> = {}, portalEyes?: number) => ({
  itemHeld: (item: string): number => items[item] ?? 0,
  portalEyes,
})
const reaching = (current: string) => {
  const index = GOAL_CATALOG.findIndex((goal) => goal.id === current)
  return (goal: GoalId): ReadonlyArray<GoalStageId> =>
    GOAL_CATALOG.findIndex((entry) => entry.id === goal) < index ? everyStage(goal) : []
}

describe('goalPanelModel', () => {
  it.each([
    ['goal.2', { cobblestone: 2 }, '丸石を集める 2/3'],
    ['goal.6', { diamond: 1, obsidian: 4 }, 'ダイヤを集める 1/3'],
    ['goal.6', { diamond: 1, obsidian: 40 }, '黒曜石を集める 10/10'],
    ['goal.8', { blaze_rod: 5 }, 'ブレイズロッドを集める 5/6'],
    ['goal.9', { ender_pearl: 7 }, 'エンダーパールを集める 7/12'],
    ['goal.9', { eye_of_ender: 3 }, 'エンダーアイを作る 3/12'],
  ])('counts the items of %s', (goal, items, text) => {
    const model = goalPanelModel(reaching(goal), holding(items), 'ja')

    expect(model?.stages.map((stage) => stage.text)).toContain(text)
  })

  it('counts the eyes in the portal frame once it has been read', () => {
    const read = goalPanelModel(reaching('goal.10'), holding({}, 4), 'ja')
    const unread = goalPanelModel(reaching('goal.10'), holding(), 'ja')

    expect(read?.stages.map((stage) => stage.text)).toContain('枠にアイをはめる 4/12')
    expect(unread?.stages.map((stage) => stage.text)).toContain('枠にアイをはめる')
  })

  it('keeps the real eye count on the completed frame row', () => {
    const model = goalPanelModel(
      (goal) => goal === 'goal.10' ? [GoalStageId('insert-eye')] : reaching('goal.10')(goal),
      holding({}, 1),
      'ja',
    )

    expect(model?.stages).toContainEqual(expect.objectContaining({ text: '枠にアイをはめる 1/12', status: 'done' }))
  })

  it('leaves out the crystal count, which the host cannot observe', () => {
    const model = goalPanelModel(reaching('goal.11'), holding(), 'ja')

    expect(model?.stages[0]?.text).toBe('塔の上のクリスタルを壊す')
  })

  it('shows the first goal with the log count and the current hint', () => {
    const model = goalPanelModel(completing(), holding({ oak_log: 2 }), 'ja')

    expect(model?.title).toBe('木のツルハシを作る')
    expect(model?.stages.map((stage) => stage.status)).toEqual(['current', 'pending', 'pending', 'pending', 'pending'])
    expect(model?.stages[0]).toMatchObject({ text: '原木を集める 2/3', hint: '木を長押し' })
  })

  it('counts logs of different species together', () => {
    const model = goalPanelModel(completing(), holding({ spruce_log: 1, jungle_log: 1 }), 'ja')
    expect(model?.stages[0]?.text).toBe('原木を集める 2/3')
  })

  it('keeps the shared last row current until both of its stages are done', () => {
    const model = goalPanelModel(completing('logs', 'planks', 'crafting-table', 'open-crafting-table', 'sticks'), holding(), 'en')

    expect(model?.stages.map((stage) => stage.status)).toEqual(['done', 'done', 'done', 'done', 'current'])
    expect(model?.stages[0]?.text).toBe('Collect logs 3/3')
  })

  it('moves on to the next goal', () => {
    const model = goalPanelModel((goal) => goal === 'goal.1' ? everyStage(goal) : [], holding(), 'en')

    expect(model?.title).not.toBe('Make a wooden pickaxe')
    expect(model?.stages[0]?.status).toBe('current')
  })

  it('shows nothing once every goal is done', () => {
    expect(goalPanelModel(everyStage, holding(), 'en')).toBeUndefined()
  })
})

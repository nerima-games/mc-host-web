import { GOAL_CATALOG, type GoalId, type GoalStageId } from '@nerima-games/mx-gameplay'
import { SCREEN_STRINGS, type GoalTrackerModel, type UiLanguage, type UiMessageText } from '@nerima-games/mx-ui'

const LOGS_WANTED = 3

const message = (key: string, language: UiLanguage): string | undefined => {
  const entry = (SCREEN_STRINGS as Record<string, Readonly<Record<UiLanguage, string>> | undefined>)[key]
  return entry?.[language]
}

/**
 * The first unfinished goal as the HUD panel shows it, or `undefined` once every goal is done.
 * Catalog stages that share one text are shown as one row.
 */
export const goalPanelModel = (
  completedStages: (goal: GoalId) => ReadonlyArray<GoalStageId>,
  logsHeld: number,
  language: UiLanguage,
): GoalTrackerModel | undefined => {
  for (const goal of GOAL_CATALOG) {
    const completed = new Set(completedStages(goal.id))
    if (goal.stages.every((stage) => completed.has(stage.id))) continue
    const rows = new Map<string, boolean>()
    for (const stage of goal.stages) rows.set(stage.textKey, (rows.get(stage.textKey) ?? true) && completed.has(stage.id))
    const currentKey = [...rows].find(([, done]) => !done)?.[0]
    return {
      title: (message(goal.textKey, language) ?? goal.textKey) as UiMessageText,
      stages: [...rows].map(([key, done]) => {
        const text = (message(key, language) ?? key).replace('{n}', String(Math.min(logsHeld, LOGS_WANTED)))
        const hint = message(key.replace(/^(goal\.\d+)\./, '$1.hint.'), language)
        return {
          text: text as UiMessageText,
          status: done ? 'done' : key === currentKey ? 'current' : 'pending',
          ...(hint === undefined ? {} : { hint: hint as UiMessageText }),
        }
      }),
    }
  }
  return undefined
}

import { GOAL_CATALOG, type GoalId, type GoalStageId } from '@nerima-games/mx-gameplay'
import { SCREEN_STRINGS, type GoalTrackerModel, type UiLanguage, type UiMessageText } from '@nerima-games/mx-ui'

// The items mx-gameplay counts for the stages whose text shows a count.
const COUNTED_ITEMS: Readonly<Record<string, string>> = {
  cobblestone: 'cobblestone',
  diamonds: 'diamond',
  obsidian: 'obsidian',
  blazeRods: 'blaze_rod',
  enderPearls: 'ender_pearl',
  enderEyes: 'eye_of_ender',
}

/** What the host can count; a count it cannot observe is left out of the text. */
export type GoalCounts = Readonly<{
  itemHeld: (item: string) => number
  /** Eyes in the End portal frame, or `undefined` while no frame has been read. */
  portalEyes: number | undefined
}>

const countedText = (text: string, signal: string | undefined, done: boolean, counts: GoalCounts): string => {
  const wanted = /\{n\}\/(\d+)/.exec(text)?.[1]
  const item = signal === undefined ? undefined : COUNTED_ITEMS[signal]
  const held = item === undefined
    ? signal === 'logs' ? ['oak_log', 'spruce_log', 'jungle_log', 'acacia_log'].reduce((total, log) => total + counts.itemHeld(log), 0)
      : signal === 'enderEyeInserted' ? counts.portalEyes : undefined
    : counts.itemHeld(item)
  if (wanted === undefined || held === undefined) return text.replace(/ ?\{n\}\/(?:\d+|\{total\})/, '')
  // A collected item may be spent later, so its finished row stays full. One inserted eye completes the
  // frame stage while the frame is still short of its count, so that row keeps the real number.
  return text.replace('{n}', String(done && (item !== undefined || signal === 'logs') ? Number(wanted) : Math.min(held, Number(wanted))))
}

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
  counts: GoalCounts,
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
        const signal = goal.stages.find((stage) => stage.textKey === key)?.alternatives[0]?.[0]?.signal
        const text = countedText(message(key, language) ?? key, signal, done, counts)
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

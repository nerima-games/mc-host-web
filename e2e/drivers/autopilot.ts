import type { Page } from '@playwright/test'
import { RandomSeed } from '@nerima-games/mc-kernel'
import {
  decideAutopilot,
  startAutopilot,
  type AutopilotIntent,
  type AutopilotObjective,
  type AutopilotOutcome,
} from '@nerima-games/mx-gameplay'

import { strikeDragon } from './exec/dragon'
import { useEndPortalBlock } from './exec/end-portal'
import { autopilotObservation } from './exec/observation'
import { craft, select, smelt } from './exec/screen'
import { attack, breakBlock, look, place, useItem, wait, walk, type Acted } from './exec/world'

type DirectIntent = Exclude<AutopilotIntent, { _tag: 'Equip' | 'Drop' }>

const directIntent = (intent: AutopilotIntent): DirectIntent => {
  if (intent._tag === 'Equip' || intent._tag === 'Drop') {
    throw new Error(`decideAutopilot returned unsupported intent: ${intent._tag}`)
  }
  return intent
}

const act = (page: Page, intent: Exclude<DirectIntent, { _tag: 'UseItem' | 'Break' }>): Promise<AutopilotOutcome> => {
  switch (intent._tag) {
    case 'Walk': return walk(page, intent)
    case 'Look': return look(page, intent)
    case 'Place': return place(page, intent)
    case 'UseBlock': return useEndPortalBlock(page, intent)
    case 'Attack': return intent.target === 'ender-dragon' ? strikeDragon(page, intent.target) : attack(page, intent)
    case 'Craft': return craft(page, intent)
    case 'Smelt': return smelt(page, intent)
    case 'Select': return select(page, intent)
    case 'Wait': return wait(page, intent)
  }
}

const execute = async (page: Page, intent: DirectIntent): Promise<Acted> => {
  switch (intent._tag) {
    case 'UseItem': return useItem(page)
    case 'Break': return breakBlock(page, intent)
    default: return { outcome: await act(page, intent) }
  }
}

export type AutopilotRun =
  | { readonly finished: true; readonly intents: ReadonlyArray<string> }
  | { readonly finished: false; readonly intents: ReadonlyArray<string>; readonly reason: string }

export type AutopilotLimits = Readonly<{ maxIntents: number; timeoutMs: number }>

/** Observe, decide, act until the autopilot finishes, gives up, or a limit is reached. */
export const runAutopilot = async (
  page: Page,
  objective: AutopilotObjective,
  limits: AutopilotLimits,
): Promise<AutopilotRun> => {
  const deadline = Date.now() + limits.timeoutMs
  const intents: string[] = []
  let memory = startAutopilot(objective, RandomSeed(20260728))
  let acted: Acted | undefined
  // Every pass either returns or appends an intent, so `maxIntents` bounds the loop. The limits
  // are checked after deciding, so a goal reached by the last intent still counts.
  for (;;) {
    const seen = acted?.seen ?? await autopilotObservation(page)
    const decision = decideAutopilot(memory, seen, acted?.outcome)
    if (decision._tag === 'Finished') return { finished: true, intents }
    if (decision._tag === 'GaveUp') {
      const detail = decision.reason === 'ActionFailed' ? ` ${JSON.stringify(decision.outcome)}` : ''
      return { finished: false, intents, reason: `${decision.reason}${detail}` }
    }
    const intent = directIntent(decision.intent)
    if (intents.length >= limits.maxIntents) return { finished: false, intents, reason: 'intent limit' }
    if (Date.now() >= deadline) return { finished: false, intents, reason: 'deadline' }
    memory = decision.memory
    intents.push(intent._tag)
    acted = await execute(page, intent)
    if (acted.note !== undefined) intents[intents.length - 1] = `${intent._tag}(${acted.note})`
  }
}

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
import { useBlockOrFillFrame } from './exec/end-portal'
import { autopilotObservation } from './exec/observation'
import { craft, select, smelt } from './exec/screen'
import { attack, breakBlock, look, place, useItem, wait, walk } from './exec/world'

const execute = (page: Page, intent: AutopilotIntent): Promise<AutopilotOutcome> => {
  switch (intent._tag) {
    case 'Walk': return walk(page, intent)
    case 'Look': return look(page, intent)
    case 'Break': return breakBlock(page, intent)
    case 'Place': return place(page, intent)
    case 'UseItem': return useItem(page)
    case 'UseBlock': return useBlockOrFillFrame(page, intent)
    case 'Attack': return intent.target === 'ender-dragon' ? strikeDragon(page, intent.target) : attack(page, intent)
    case 'Craft': return craft(page, intent)
    case 'Smelt': return smelt(page, intent)
    case 'Select': return select(page, intent)
    case 'Wait': return wait(page, intent)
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
  let outcome: AutopilotOutcome | undefined
  // Every pass either returns or appends an intent, so `maxIntents` bounds the loop. The limits
  // are checked after deciding, so a goal reached by the last intent still counts.
  for (;;) {
    const decision = decideAutopilot(memory, await autopilotObservation(page), outcome)
    if (decision._tag === 'Finished') return { finished: true, intents }
    if (decision._tag === 'GaveUp') {
      const detail = decision.reason === 'ActionFailed' ? ` ${JSON.stringify(decision.outcome)}` : ''
      return { finished: false, intents, reason: `${decision.reason}${detail}` }
    }
    if (intents.length >= limits.maxIntents) return { finished: false, intents, reason: 'intent limit' }
    if (Date.now() >= deadline) return { finished: false, intents, reason: 'deadline' }
    memory = decision.memory
    intents.push(decision.intent._tag)
    outcome = await execute(page, decision.intent)
  }
}

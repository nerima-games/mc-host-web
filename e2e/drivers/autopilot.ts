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
import { fendOff } from './exec/fend-off'
import { autopilotObservation } from './exec/observation'
import { craft, select, smelt } from './exec/screen'
import { attack, breakBlock, look, place, useItem, wait, walk, type Acted } from './exec/world'

const act = (page: Page, intent: Exclude<AutopilotIntent, { _tag: 'UseItem' }>, guard: () => Promise<void>): Promise<AutopilotOutcome> => {
  switch (intent._tag) {
    case 'Walk': return walk(page, intent)
    case 'Look': return look(page, intent)
    case 'Break': return breakBlock(page, intent, guard)
    case 'Place': return place(page, intent)
    case 'UseBlock': return useEndPortalBlock(page, intent)
    case 'Attack': return intent.target === 'ender-dragon' ? strikeDragon(page, intent.target) : attack(page, intent)
    case 'Craft': return craft(page, intent)
    case 'Smelt': return smelt(page, intent)
    case 'Select': return select(page, intent)
    case 'Wait': return wait(page, intent)
  }
}

const execute = async (page: Page, intent: AutopilotIntent, guard: () => Promise<void>): Promise<Acted> =>
  intent._tag === 'UseItem' ? useItem(page) : { outcome: await act(page, intent, guard) }

export type AutopilotRun =
  | { readonly finished: true; readonly intents: ReadonlyArray<string> }
  | { readonly finished: false; readonly intents: ReadonlyArray<string>; readonly reason: string }

export type AutopilotLimits = Readonly<{
  maxIntents: number
  timeoutMs: number
  /** Fights mobs that come near between two intents, for a section that builds in the open at night. */
  fendsOffMobs?: boolean
}>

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
  const guard = async (): Promise<void> => {
    // The autopilot still counts on the item it selected last.
    if (limits.fendsOffMobs === true && await fendOff(page) && memory.selected !== undefined) {
      await select(page, { _tag: 'Select', location: memory.selected })
    }
  }
  // Every pass either returns or appends an intent, so `maxIntents` bounds the loop. The limits
  // are checked after deciding, so a goal reached by the last intent still counts.
  for (;;) {
    await guard()
    const seen = acted?.seen ?? await autopilotObservation(page)
    const decision = decideAutopilot(memory, seen, acted?.outcome)
    if (decision._tag === 'Finished') return { finished: true, intents }
    if (decision._tag === 'GaveUp') {
      const detail = decision.reason === 'ActionFailed' ? ` ${JSON.stringify(decision.outcome)}` : ''
      return { finished: false, intents, reason: `${decision.reason}${detail}` }
    }
    if (intents.length >= limits.maxIntents) return { finished: false, intents, reason: 'intent limit' }
    if (Date.now() >= deadline) return { finished: false, intents, reason: 'deadline' }
    memory = decision.memory
    intents.push(decision.intent._tag)
    acted = await execute(page, decision.intent, guard)
  }
}

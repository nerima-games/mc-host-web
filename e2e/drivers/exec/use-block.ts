import type { Page } from '@playwright/test'
import { blockTypeOfId } from '@nerima-games/mc-kernel'
import type { AutopilotIntent, AutopilotObservation, AutopilotOutcome } from '@nerima-games/mx-gameplay'
import { Result } from 'effect'

import { autopilotObservation } from './observation'
import { useBlock } from './world'

type UseBlockIntent = Extract<AutopilotIntent, { _tag: 'UseBlock' }>

const SLEEP_TIMEOUT_MS = 10_000

/** Sleeping rewinds the clock to dawn. */
const slept = async (page: Page, before: AutopilotObservation): Promise<AutopilotOutcome> => {
  const deadline = Date.now() + SLEEP_TIMEOUT_MS
  while (Date.now() < deadline) {
    if ((await autopilotObservation(page)).time.ticks < before.time.ticks) return { _tag: 'Completed' }
    await page.waitForTimeout(100)
  }
  return { _tag: 'Failed', reason: 'Blocked' }
}

/**
 * A bed takes effect some frames after the click, so wait for it: deciding on the old state makes
 * the autopilot click again while the sleeper's view is still up.
 */
export const useBlockAndSettle = async (page: Page, intent: UseBlockIntent): Promise<AutopilotOutcome> => {
  const { x, y, z } = intent.target
  const before = await autopilotObservation(page)
  const seen = before.blocks.find(({ position }) => position.x === x && position.y === y && position.z === z)
  const outcome = await useBlock(page, intent)
  if (seen === undefined || Result.getOrThrow(blockTypeOfId(seen.block)) !== 'bed') return outcome
  return slept(page, before)
}

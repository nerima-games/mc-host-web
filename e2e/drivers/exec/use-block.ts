import type { Page } from '@playwright/test'
import { blockTypeOfId } from '@nerima-games/mc-kernel'
import type { AutopilotIntent, AutopilotObservation, AutopilotOutcome } from '@nerima-games/mx-gameplay'
import { Result } from 'effect'

import { ensurePointerLock, lookAtPoint } from '../navigate'
import { autopilotObservation } from './observation'
import { useBlock } from './world'

type UseBlockIntent = Extract<AutopilotIntent, { _tag: 'UseBlock' }>

const EFFECT_TIMEOUT_MS = 10_000

const slotsChanged = (before: AutopilotObservation, after: AutopilotObservation): boolean =>
  JSON.stringify(after.storage.inventory.slots) !== JSON.stringify(before.storage.inventory.slots)

/** Sleeping rewinds the clock to dawn. */
const slept = (before: AutopilotObservation, after: AutopilotObservation): boolean =>
  after.time.ticks < before.time.ticks

const eventually = async (
  page: Page,
  before: AutopilotObservation,
  happened: (before: AutopilotObservation, after: AutopilotObservation) => boolean,
): Promise<AutopilotOutcome> => {
  const deadline = Date.now() + EFFECT_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (happened(before, await autopilotObservation(page))) return { _tag: 'Completed' }
    await page.waitForTimeout(100)
  }
  return { _tag: 'Failed', reason: 'Blocked' }
}

/**
 * A `UseBlock` on a cell with no block in sight pours the held bucket into it: aim at the top face
 * of the block below, because a ray through the cell's centre would land beyond it.
 *
 * Beds and buckets take effect some frames after the click, so wait for it: deciding on the old
 * state makes the autopilot click again, which wakes the sleeper's view or undoes the bucket.
 */
export const useBlockAndSettle = async (page: Page, intent: UseBlockIntent): Promise<AutopilotOutcome> => {
  const { x, y, z } = intent.target
  const before = await autopilotObservation(page)
  const seen = before.blocks.find(({ position }) => position.x === x && position.y === y && position.z === z)
  if (seen === undefined) {
    await ensurePointerLock(page)
    await lookAtPoint(page, { x: x + 0.5, y: y - 0.01, z: z + 0.5 })
    await page.mouse.down({ button: 'right' })
    await page.mouse.up({ button: 'right' })
    return eventually(page, before, slotsChanged)
  }
  const outcome = await useBlock(page, intent)
  const type = Result.getOrThrow(blockTypeOfId(seen.block))
  if (type === 'bed') return eventually(page, before, slept)
  if (type === 'water' || type === 'lava') return eventually(page, before, slotsChanged)
  return outcome
}

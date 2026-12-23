import type { Page } from '@playwright/test'
import { Result } from 'effect'
import { blockTypeOfId } from '@nerima-games/mc-kernel'
import type { AutopilotIntent, AutopilotOutcome } from '@nerima-games/mx-gameplay'

import { ensurePointerLock, lookAtPoint, type Point } from '../navigate'
import { autopilotObservation } from './observation'
import { useBlock } from './world'

type UseBlock = Extract<AutopilotIntent, { _tag: 'UseBlock' }>

const EFFECT_TIMEOUT_MS = 10_000

const isEmptyFrame = async (page: Page, at: Point): Promise<boolean> =>
  (await autopilotObservation(page)).blocks.some(({ position, block }) =>
    position.x === at.x && position.y === at.y && position.z === at.z
    && Result.getOrUndefined(blockTypeOfId(block)) === 'end_portal_frame')

/**
 * The host throws the held eye of ender on any click that does not land on an empty
 * frame, so filling a frame returns only once the frame shows the eye: an observation
 * taken before that would ask for the same frame again.
 */
export const useBlockOrFillFrame = async (page: Page, intent: UseBlock): Promise<AutopilotOutcome> => {
  if (!(await isEmptyFrame(page, intent.target))) return useBlock(page, intent)
  await ensurePointerLock(page)
  const { x, y, z } = intent.target
  // High on the frame, so that the ray clears the frames standing in front of it.
  await lookAtPoint(page, { x: x + 0.5, y: y + 0.75, z: z + 0.5 })
  await page.mouse.down({ button: 'right' })
  await page.mouse.up({ button: 'right' })
  const deadline = Date.now() + EFFECT_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (!(await isEmptyFrame(page, intent.target))) return { _tag: 'Completed' }
    await page.waitForTimeout(100)
  }
  return { _tag: 'Failed', reason: 'Blocked' }
}

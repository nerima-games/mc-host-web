import type { Page } from '@playwright/test'
import { Result } from 'effect'
import { blockTypeOfId } from '@nerima-games/mc-kernel'
import type { AutopilotIntent, AutopilotOutcome } from '@nerima-games/mx-gameplay'

import { ensurePointerLock, lookAtPoint, type Point } from '../navigate'
import { autopilotObservation } from './observation'
import { useBlockAndSettle } from './use-block'

type UseBlock = Extract<AutopilotIntent, { _tag: 'UseBlock' }>

const EFFECT_TIMEOUT_MS = 10_000

const blockTypeAt = async (page: Page, at: Point): Promise<string | undefined> => {
  const seen = (await autopilotObservation(page)).blocks.find(({ position }) =>
    position.x === at.x && position.y === at.y && position.z === at.z)
  return seen === undefined ? undefined : Result.getOrUndefined(blockTypeOfId(seen.block))
}

/**
 * The host targets every block as a full cube, and the portal and its frames are level
 * with each other, so the aim is just under the top face: any lower and the ray from
 * outside the ring stops at a nearer frame. A click that does not land on an empty frame
 * throws the held eye of ender. Both clicks return only once their effect is observed, the
 * frame showing its eye or the player changing dimension: an observation taken before that
 * would ask for the same click again.
 */
export const useEndPortalBlock = async (page: Page, intent: UseBlock): Promise<AutopilotOutcome> => {
  const type = await blockTypeAt(page, intent.target)
  if (type !== 'end_portal_frame' && type !== 'end_portal') return useBlockAndSettle(page, intent)
  await ensurePointerLock(page)
  const dimensionOf = async (): Promise<string> => (await autopilotObservation(page)).pose.feetPosition.dimension
  const from = await dimensionOf()
  const landed = type === 'end_portal'
    ? async (): Promise<boolean> => await dimensionOf() !== from
    : async (): Promise<boolean> => await blockTypeAt(page, intent.target) === 'end_portal_frame_filled'
  const { x, y, z } = intent.target
  await lookAtPoint(page, { x: x + 0.5, y: y + 0.95, z: z + 0.5 })
  await page.mouse.down({ button: 'right' })
  await page.mouse.up({ button: 'right' })
  const deadline = Date.now() + EFFECT_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (await landed()) return { _tag: 'Completed' }
    await page.waitForTimeout(100)
  }
  return { _tag: 'Failed', reason: 'Blocked' }
}

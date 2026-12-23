import type { Page } from '@playwright/test'
import type { AutopilotOutcome } from '@nerima-games/mx-gameplay'

import { ensurePointerLock, lookAtPoint } from '../navigate'
import { autopilotObservation } from './observation'

const MAX_SWINGS = 40

/**
 * The dragon leaves sight within seconds of being seen, so one intent keeps swinging
 * for as long as it stays there. A dragon already gone is `Completed` with no swing:
 * the autopilot observes again and waits for the next perch.
 */
export const strikeDragon = async (page: Page, target: string): Promise<AutopilotOutcome> => {
  await ensurePointerLock(page)
  for (let swing = 0; swing < MAX_SWINGS; swing += 1) {
    const seen = (await autopilotObservation(page)).entities.find(({ id }) => id === target)
    if (seen === undefined) break
    await lookAtPoint(page, { ...seen.position, y: seen.position.y + 0.7 })
    await page.mouse.down()
    await page.mouse.up()
    // The host takes one click per frame.
    await page.waitForTimeout(100)
  }
  return { _tag: 'Completed' }
}

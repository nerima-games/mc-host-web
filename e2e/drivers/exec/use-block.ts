import type { Page } from '@playwright/test'
import { blockTypeOfId } from '@nerima-games/mc-kernel'
import type { AutopilotIntent, AutopilotObservation, AutopilotOutcome } from '@nerima-games/mx-gameplay'
import { Result } from 'effect'

import { ensurePointerLock, lookAtPoint, type Point } from '../navigate'
import { autopilotObservation, countOf } from './observation'
import { useBlock } from './world'

type UseBlockIntent = Extract<AutopilotIntent, { _tag: 'UseBlock' }>
type Happened = (before: AutopilotObservation, after: AutopilotObservation) => boolean

const EFFECT_TIMEOUT_MS = 10_000

/** Sleeping rewinds the clock to dawn. */
const slept: Happened = (before, after) => after.time.ticks < before.time.ticks

const bucketChanged: Happened = (before, after) => countOf(after, 'water_bucket') !== countOf(before, 'water_bucket')

const eventually = async (page: Page, before: AutopilotObservation, happened: Happened): Promise<AutopilotOutcome> => {
  const deadline = Date.now() + EFFECT_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (happened(before, await autopilotObservation(page))) return { _tag: 'Completed' }
    await page.waitForTimeout(100)
  }
  return { _tag: 'Failed', reason: 'Blocked' }
}

const typeAt = ({ blocks }: AutopilotObservation, { x, y, z }: Point): string | undefined => {
  const seen = blocks.find(({ position }) => position.x === x && position.y === y && position.z === z)
  return seen === undefined ? undefined : Result.getOrThrow(blockTypeOfId(seen.block))
}

const isBeside = (seen: AutopilotObservation, { x, y, z }: Point, type: string): boolean =>
  [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([dx = 0, dz = 0]) => typeAt(seen, { x: x + dx, y, z: z + dz }) === type)

/** The autopilot pours water into an empty cell beside lava; its other clicks on empty cells light a portal. */
const isPour = (seen: AutopilotObservation, target: Point): boolean =>
  typeAt(seen, target) === undefined && countOf(seen, 'water_bucket') > 0 && isBeside(seen, target, 'lava')

/** Water flowing nearer the player hides the source, so the cell to take water from can be out of sight. */
const isCollect = (seen: AutopilotObservation, target: Point): boolean => {
  const type = typeAt(seen, target)
  if (type !== undefined) return type === 'water'
  return countOf(seen, 'water_bucket') === 0 && countOf(seen, 'bucket') > 0 && isBeside(seen, target, 'water')
}

/**
 * Beds and buckets take effect some frames after the click, so wait for it: deciding on the old
 * state makes the autopilot click again, which wakes the sleeper's view or undoes the bucket.
 */
export const useBlockAndSettle = async (page: Page, intent: UseBlockIntent): Promise<AutopilotOutcome> => {
  const { x, y, z } = intent.target
  const before = await autopilotObservation(page)
  if (isPour(before, intent.target)) {
    await ensurePointerLock(page)
    // Water lands in front of the face that was clicked: a ray through the empty cell's centre would end beyond it.
    await lookAtPoint(page, { x: x + 0.5, y: y - 0.01, z: z + 0.5 })
    await page.mouse.down({ button: 'right' })
    await page.mouse.up({ button: 'right' })
    return eventually(page, before, bucketChanged)
  }
  const outcome = await useBlock(page, intent)
  if (typeAt(before, intent.target) === 'bed') return eventually(page, before, slept)
  if (isCollect(before, intent.target)) return eventually(page, before, bucketChanged)
  return outcome
}

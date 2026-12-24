import { expect, type Page, type TestInfo } from '@playwright/test'

import type { ChunkObservation, ObservedColumn } from '../../apps/web/qa-world-observation'
import { callQa } from './qa'
import { autoStartSessions } from './session'

/** Creative mode, so that standing over a far column cannot hurt the player. */
export const startWorld = async (page: Page, sessionId: string, bootTimeout?: number): Promise<void> => {
  await autoStartSessions(page)
  await page.goto(`/?${new URLSearchParams({ session: sessionId, create: '1', name: sessionId, mode: 'creative' }).toString()}`)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running', bootTimeout === undefined ? undefined : { timeout: bootTimeout })
}

/** Moves the player to a column, on its surface unless a `pose` says where to stand and look. */
export const travel = async (
  page: Page,
  destination: {
    readonly x: number
    readonly z: number
    readonly pose?: { readonly y: number; readonly yawRadians: number; readonly pitchRadians: number }
  },
): Promise<void> => {
  await page.evaluate(async (input) => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as {
      readonly dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ _tag: string; error?: unknown }>
    }
    const result = await qa.dispatch('world', 'travel', input)
    if (result._tag !== 'Success') throw new Error(`world.travel failed: ${JSON.stringify(result.error)}`)
  }, destination)
}

/** Moves the player to a column and reads the chunks loaded around it. */
export const observeAt = async (page: Page, x: number, z: number): Promise<ReadonlyArray<ObservedColumn>> => {
  await travel(page, { x, z })
  const observation = await callQa<ChunkObservation>(page, 'world.chunks')
  expect(observation.chunks).toBe(9)
  return observation.columns
}

export const stateChangesOf = (page: Page): Promise<number> =>
  page.evaluate(() => {
    const transport = window.__NERIMA_GAMES_QA__
    if (transport === undefined) throw new Error('missing QA transport')
    return transport.stateChangingQaCommands
  })

export const recordStateChanges = (testInfo: TestInfo, changes: number): void => {
  testInfo.annotations.push({ type: 'qa-state-changes', description: String(changes) })
}

import { expect, type Page, type TestInfo } from '@playwright/test'
import { GoalStageId } from '@nerima-games/mx-gameplay'

import type { FixtureId } from '../../../test/fixtures/build'
import { openFixture } from '../../helpers/open-fixture'
import { runAutopilot, type AutopilotRun } from '../autopilot'
import { ensurePointerLock } from '../navigate'

export type Stage = Readonly<{
  id: string
  title: string
  /** The saved world the section run starts from. */
  fixture: FixtureId
  end: string
  /** Played first, within the time of the stage. */
  before?: (page: Page) => Promise<void>
}>

/** One section has to fit in ten minutes, including opening its world. */
const STAGE_LIMITS = { maxIntents: 200, timeoutMs: 8 * 60_000 }

export const playStage = async (page: Page, stage: Stage): Promise<AutopilotRun> => {
  // The stage deadline is only checked between intents, so a screen that never opens must fail on its own.
  page.setDefaultTimeout(10_000)
  await ensurePointerLock(page)
  const started = Date.now()
  await stage.before?.(page)
  return runAutopilot(page, { start: GoalStageId('logs'), end: GoalStageId(stage.end) }, {
    ...STAGE_LIMITS,
    timeoutMs: STAGE_LIMITS.timeoutMs - (Date.now() - started),
  })
}

const stateChanges = (page: Page): Promise<number | undefined> => page.evaluate(() =>
  (window.__NERIMA_GAMES_QA__ as { stateChangingQaCommands: number } | undefined)?.stateChangingQaCommands)

/** Runs one stage from its saved world and records what the status converter reads. */
export const runSection = async (page: Page, testInfo: TestInfo, stage: Stage): Promise<void> => {
  await openFixture(page, stage.fixture)
  const started = Date.now()
  let run: AutopilotRun | undefined
  try {
    run = await playStage(page, stage)
    expect(run.finished ? 'finished' : run.reason, run.intents.join(' ')).toBe('finished')
    expect(await stateChanges(page)).toBe(0)
  } finally {
    const ms = Date.now() - started
    const qaCommands = await stateChanges(page)
    const passed = run?.finished === true && qaCommands === 0
    testInfo.annotations.push(
      { type: 'status-steps', description: JSON.stringify([{ name: `${stage.id} ${stage.title}`, ms, result: passed ? 'pass' : 'fail' }]) },
      { type: 'status-value', description: String(Math.round(ms / 1000)) },
      { type: 'status-unit', description: 's' },
      { type: 'status-threshold', description: `検証用ワールド ${stage.fixture} から 600 秒以内` },
      ...(qaCommands === undefined ? [] : [{ type: 'qa-state-changes', description: String(qaCommands) }]),
    )
  }
}

import { expect, type ConsoleMessage, type Page } from '@playwright/test'
import { catalogTags, test } from './catalog/cases/measured'

import { callQa } from './helpers/qa'
import { autoStartSessions, startGameSession } from './helpers/session'

const CATALOG_TAGS = catalogTags('audio-runtime')

type AudioReport = {
  readonly availability: string
  readonly contextState: string | null
  readonly unlockAttempts: number
  readonly activeTones: number
}

type AudioSnapshot = {
  readonly cueIds: ReadonlyArray<string>
  readonly captions: ReadonlyArray<{
    readonly cueId: string
    readonly reason: string
  }>
}

type PageFaults = {
  readonly consoleErrors: ReadonlyArray<string>
  readonly pageErrors: ReadonlyArray<string>
}

const watchForFaults = (page: Page): PageFaults => {
  const consoleErrors: Array<string> = []
  const pageErrors: Array<string> = []
  page.on('console', (message: ConsoleMessage) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error: Error) => pageErrors.push(`${error.name}: ${error.message}`))
  return { consoleErrors, pageErrors }
}

test('unlocks Web Audio and schedules a player-hurt node from a game event', { tag: CATALOG_TAGS.concat('@ledger:gap/audio-live') }, async ({ page }) => {
  const faults = watchForFaults(page)
  await startGameSession(page)

  await page.locator('canvas').click({ position: { x: 8, y: 8 } })
  await expect.poll(async () => callQa<AudioReport>(page, 'audio.report')).toMatchObject({
    availability: 'ready',
    contextState: 'running',
    unlockAttempts: 1,
  })

  const result = await page.evaluate(async () => {
    const transport = window.__NERIMA_GAMES_QA__
    if (transport === undefined) throw new Error('missing QA transport')
    const run = async (namespace: string, operation: string): Promise<unknown> => {
      const result = await transport.dispatch(namespace, operation, null)
      if (result._tag === 'Failure') {
        throw new Error(`QA command failed: ${namespace}.${operation}: ${JSON.stringify(result.error)}`)
      }
      return result.value
    }
    const [, report, snapshot] = await Promise.all([
      run('gameplay', 'damage'),
      run('audio', 'report'),
      run('audio', 'snapshot'),
    ])
    return { report, snapshot }
  }) as { readonly report: AudioReport; readonly snapshot: AudioSnapshot }

  expect(result.report.activeTones).toBeGreaterThan(0)
  expect(result.snapshot.cueIds).toContain('playerHurt')
  expect(result.snapshot.captions).toContainEqual(expect.objectContaining({
    cueId: 'playerHurt',
    reason: 'audible',
  }))
  expect(faults).toEqual({ consoleErrors: [], pageErrors: [] })
})

const cueCount = (audio: AudioSnapshot, cueId: string): number =>
  audio.cueIds.filter((id) => id === cueId).length

test('rings blockBreak once when a Creative break completes', { tag: CATALOG_TAGS }, async ({ page }) => {
  const faults = watchForFaults(page)
  await autoStartSessions(page)
  await page.goto('/?session=audio-creative-break&create=1&name=audio-creative-break&mode=creative')
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running', { timeout: 120_000 })

  const canvas = page.locator('#game-canvas')
  await canvas.hover()
  await page.evaluate(() => {
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => document.querySelector('#game-canvas') })
    document.dispatchEvent(new Event('pointerlockchange'))
  })

  const before = await callQa<AudioSnapshot>(page, 'audio.snapshot')
  await callQa(page, 'gameplay.seedCreativeBreakEncounter')
  const completedBefore = Number(await canvas.getAttribute('data-breaks-completed'))
  await page.mouse.down({ button: 'left' })
  try {
    await expect.poll(async () => Number(await canvas.getAttribute('data-breaks-completed')), { timeout: 60_000 })
      .toBe(completedBefore + 1)
  } finally {
    await page.mouse.up({ button: 'left' })
  }

  const after = await callQa<AudioSnapshot>(page, 'audio.snapshot')
  expect(cueCount(after, 'blockBreak') - cueCount(before, 'blockBreak')).toBe(1)
  expect(faults).toEqual({ consoleErrors: [], pageErrors: [] })
})

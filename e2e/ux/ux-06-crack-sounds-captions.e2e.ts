import { expect, test } from '@playwright/test'
import { lockPointer, lookAt } from '../drivers/input'
import { observe } from '../drivers/observe'
import { openFixture } from '../helpers/open-fixture'

type Recording = {
  running: boolean
  maxProgress: number
  currentProgress: number | null
  maxCaptionLines: number
  samples: number
  cues: string[]
}

declare global {
  interface Window { __ux06?: Recording }
}

const HOTBAR_OAK_LOG = 'Digit2'
const BREAK_DEADLINE_MS = 15_000
const LOG_RETURN_DEADLINE_MS = 10_000

// docs/ux/50 section 2, UX#6: holding the dig button on a log gives crack
// progress, two sound events and two caption lines. F03 carries 16 oak logs in
// hotbar slot 2, so the spec places one with the use button and digs it.
test('digging a log shows cracks, two sounds and two captions', { tag: ['@ux:6', '@measured'] }, async ({ page }, testInfo) => {
  await openFixture(page, 'F03')
  await lockPointer(page)
  await page.keyboard.press(HOTBAR_OAK_LOG)
  await lookAt(page, Math.PI, -0.7)
  const logsBefore = (await observe<{ inventory: { slots: Array<{ count: number } | null> } }>(page, 'gameplay.snapshot')).inventory.slots[1]?.count
  await page.mouse.down({ button: 'right' })
  await page.mouse.up({ button: 'right' })
  await expect.poll(async () =>
    (await observe<{ inventory: { slots: Array<{ count: number } | null> } }>(page, 'gameplay.snapshot')).inventory.slots[1]?.count,
  ).toBe((logsBefore ?? 0) - 1)

  await page.evaluate(async () => {
    const recording: Recording = { running: true, maxProgress: 0, currentProgress: null, maxCaptionLines: 0, samples: 0, cues: [] }
    window.__ux06 = recording
    const transport = window.__NERIMA_GAMES_QA__
    if (transport === undefined) throw new Error('missing QA transport')
    const cueKeys = async (): Promise<string[]> => {
      const result = await transport.dispatch('audio', 'snapshot', null)
      if (result._tag === 'Failure') throw new Error(JSON.stringify(result.error))
      return (result.value as { captions: Array<{ cueId: string; atSecs: number }> }).captions.map((c) => `${c.cueId}@${String(c.atSecs)}`)
    }
    const earlier = new Set(await cueKeys())
    const sample = async (): Promise<void> => {
      const bar = document.querySelector('[data-mx-ui="crosshair-progress"]')
      const value = bar === null || bar.hasAttribute('hidden') ? null : Number(bar.getAttribute('aria-valuenow'))
      recording.currentProgress = value
      if (value !== null) recording.maxProgress = Math.max(recording.maxProgress, value)
      recording.maxCaptionLines = Math.max(recording.maxCaptionLines, document.querySelectorAll('[data-mx-ui="caption-line"]:not([hidden])').length)
      for (const key of await cueKeys()) if (!earlier.has(key) && !recording.cues.includes(key)) recording.cues.push(key)
      recording.samples += 1
      if (recording.running) requestAnimationFrame(() => { void sample() })
    }
    void sample()
  })
  await page.mouse.down({ button: 'left' })
  const startedAt = Date.now()
  let broke = false
  while (!broke && Date.now() - startedAt < BREAK_DEADLINE_MS) {
    await page.waitForTimeout(200)
    const recording = await page.evaluate(() => window.__ux06 as Recording)
    broke = recording.maxProgress > 0 && recording.currentProgress === null
  }
  await page.mouse.up({ button: 'left' })
  let logReturned = false
  const brokeAt = Date.now()
  if (broke) await page.keyboard.down('KeyW')
  try {
    while (broke && !logReturned && Date.now() - brokeAt < LOG_RETURN_DEADLINE_MS) {
      await page.waitForTimeout(200)
      logReturned = (await observe<{ inventory: { slots: Array<{ count: number } | null> } }>(page, 'gameplay.snapshot')).inventory.slots[1]?.count === logsBefore
    }
  } finally {
    if (broke) await page.keyboard.up('KeyW')
  }
  if (logReturned) {
    const { samples } = await page.evaluate(() => window.__ux06 as Recording)
    await page.waitForFunction((since) => (window.__ux06 as Recording).samples >= since + 2, samples)
  }
  const result = await page.evaluate(() => {
    const recording = window.__ux06 as Recording
    recording.running = false
    return recording
  })
  const qaCommands = await page.evaluate(() => (window.__NERIMA_GAMES_QA__ as { stateChangingQaCommands: number } | undefined)?.stateChangingQaCommands)
  const crackPercent = Math.round(result.maxProgress)
  testInfo.annotations.push({
    type: 'status-value',
    description: `ひび ${String(crackPercent)}%・字幕 ${String(result.maxCaptionLines)} 行・音 ${String(result.cues.length)} 件`,
  })
  testInfo.annotations.push({ type: 'status-threshold', description: 'ひび 10% 以上（段階 1）・字幕 2 行・音 2 件' })
  testInfo.annotations.push({ type: 'status-unit', description: '件' })
  testInfo.annotations.push({ type: 'log-returned', description: String(logReturned) })
  testInfo.annotations.push({ type: 'qa-state-changes', description: String(qaCommands) })
  expect(broke).toBe(true)
  expect(logReturned).toBe(true)
  expect(crackPercent).toBeGreaterThanOrEqual(10)
  expect(result.maxCaptionLines).toBeGreaterThanOrEqual(2)
  expect(result.cues.length).toBeGreaterThanOrEqual(2)
  expect(qaCommands).toBe(0)
})

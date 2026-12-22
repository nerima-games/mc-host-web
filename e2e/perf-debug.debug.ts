import { expect, test } from '@playwright/test'
import { CANVAS_CENTER_X, TURN_PIXELS, sweepView } from '../perf/browser'
import { type ConditionEvidence, verifyConditions } from '../perf/conditions'
import { observeTeleport, readCatalog, readPlayer, readReadiness, readStart, readStateChangingCommands, startWindowRecording, stopWindowRecording } from '../perf/observe'
import { startGameSession } from './helpers/session'
import { E2E_PERF_DEBUG_BASE_URL } from '../playwright.config'

// Pointer lock needs the full Chromium, as in the real-input project.
test.use({ baseURL: E2E_PERF_DEBUG_BASE_URL, channel: 'chromium' })

test('performance QA reads heap and completes a relative teleport', async ({ page }) => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  const result = await page.evaluate(async () => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as {
      readonly dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ _tag: string; value?: unknown }>
      readonly stateChangingQaCommands: number
    }
    const beforeCount = qa.stateChangingQaCommands
    const before = await qa.dispatch('gameplay', 'snapshot', null)
    const memory = await qa.dispatch('perf', 'memory', null)
    const moved = await qa.dispatch('perf.debug', 'teleport', { dx: 200, dz: 0 })
    return { before, memory, moved, changes: qa.stateChangingQaCommands - beforeCount }
  })
  expect(result.memory).toMatchObject({ _tag: 'Success', value: { available: true, nowBytes: expect.any(Number) } })
  expect(result.moved._tag).toBe('Success')
  const before = result.before.value as { pose: { feetPosition: { x: number; z: number } } }
  expect(result.moved.value).toMatchObject({ feetPosition: { x: before.pose.feetPosition.x + 200, z: before.pose.feetPosition.z } })
  expect(result.changes).toBe(1)
})

test.describe('performance observations', () => {
  test('reads a ready ring, real input and a teleport, and rejects synthetic input', async ({ page }) => {
    await startGameSession(page)
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
    const canvas = page.locator('#game-canvas')
    await expect(canvas).toHaveAttribute('data-world-source', 'generated')
    const catalog = await readCatalog(page)
    const start = await readStart(page)
    const distance = Number(await canvas.getAttribute('data-stream-radius'))
    await canvas.click()
    await page.waitForFunction(() => document.pointerLockElement?.id === 'game-canvas')
    await expect.poll(async () => {
      await sweepView(page, CANVAS_CENTER_X, 1)
      await sweepView(page, CANVAS_CENTER_X + TURN_PIXELS, -1)
      return (await readReadiness(page, distance)).ready
    }, { timeout: 30_000 }).toBe(true)

    const before = await readPlayer(page)
    const commandsBefore = await readStateChangingCommands(page)
    await startWindowRecording(page)
    await sweepView(page, CANVAS_CENTER_X, 1)
    const recording = await stopWindowRecording(page)
    const after = await readPlayer(page)
    const commandsAfter = await readStateChangingCommands(page)
    const evidence: ConditionEvidence = {
      catalog,
      start,
      teleports: [await observeTeleport(page, { dx: 0, dz: -200 })],
      window: { ...recording, after, before, commandsAfter, commandsBefore, distance, scenario: 'verified' },
    }
    expect(verifyConditions(evidence), JSON.stringify(evidence)).toMatchObject({ realInput: 'set', teleport: 'set' })

    await startWindowRecording(page)
    await page.evaluate(() => { window.dispatchEvent(new MouseEvent('mousemove')) })
    const synthetic = await stopWindowRecording(page)
    expect(synthetic.input).toEqual({ events: 1, untrusted: 1 })
    expect(verifyConditions({ ...evidence, window: { ...evidence.window!, ...synthetic } }).realInput).toBe('unset')
  })
})

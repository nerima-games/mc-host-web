import { expect, test } from '@playwright/test'
import { isReadOnlyQa } from '../../apps/web/qa-read-only'
import { driveNovice, type NoviceProgress } from '../drivers/novice/drive'
import { novicePhrases } from '../drivers/novice-phrases'
import { readScreen } from '../drivers/novice/read-screen'
import { observe } from '../drivers/observe'
import { clearDatabase } from '../helpers/database'
import { startGameSession } from '../helpers/session'

test('novice makes a wooden pickaxe', { tag: ['@ux:5'] }, async ({ page }, testInfo) => {
  const progress: NoviceProgress = { steps: [], confused: 0 }
  const started = performance.now()
  let reason = ''
  try {
    await clearDatabase(page)
    await startGameSession(page, 'ux-05')
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
    const screen = isReadOnlyQa('ui', 'visibleText')
      ? readScreen(page)
      : Promise.reject(new Error('観測点の欠落: ui.visibleText（S2-QA・HW-1、目標パネル・進行は S2-D1・U12）'))
    const results = await Promise.allSettled([novicePhrases(), screen])
    const failures = results.filter((result) => result.status === 'rejected').map((result) => String(result.reason))
    if (failures.length) throw new Error(failures.join('; '))
    const phrases = results[0]
    if (phrases === undefined || phrases.status !== 'fulfilled') throw new Error('文言表を取得できない')
    await driveNovice(page, phrases.value, progress)
    const snapshot = await observe<{ inventory: { slots: Array<{ item: string } | null> } }>(page, 'gameplay.snapshot')
    expect(snapshot.inventory.slots.some((slot) => slot?.item === 'wooden_pickaxe')).toBe(true)
    expect(performance.now() - started).toBeLessThanOrEqual(600_000)
    const qaChanges = await page.evaluate(() => (window.__NERIMA_GAMES_QA__ as { stateChangingQaCommands?: number } | undefined)?.stateChangingQaCommands)
    expect(qaChanges).toBe(0)
  } catch (error) {
    reason = error instanceof Error ? error.message : String(error)
    progress.steps.push({ name: reason, ms: 0, result: 'fail' })
    throw error
  } finally {
    progress.steps.push({ name: `迷った回数: ${progress.confused}`, ms: 0, result: 'pass' })
    testInfo.annotations.push({ type: 'status-value', description: String((performance.now() - started) / 1000) })
    testInfo.annotations.push({ type: 'status-unit', description: '秒' })
    testInfo.annotations.push({ type: 'status-threshold', description: '600' })
    testInfo.annotations.push({ type: 'status-steps', description: JSON.stringify(progress.steps) })
    if (!page.isClosed()) {
      const qaChanges = await page.evaluate(() => (window.__NERIMA_GAMES_QA__ as { stateChangingQaCommands?: number } | undefined)?.stateChangingQaCommands).catch(() => undefined)
      if (qaChanges !== undefined) testInfo.annotations.push({ type: 'qa-state-changes', description: String(qaChanges) })
    }
  }
})

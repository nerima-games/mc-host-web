import { expect, test, type Page } from '@playwright/test'
import { isReadOnlyQa } from '../../apps/web/qa-read-only'
import { lockPointer } from '../drivers/input'
import { observe } from '../drivers/observe'
import { clearDatabase } from '../helpers/database'
import { startGameSession } from '../helpers/session'

// Contract assumed: seconds from the moment the world is ready.
const readSpawnAllowedAt = async (page: Page): Promise<number> => {
  if (!isReadOnlyQa('gameplay', 'spawn.allowedAt')) throw new Error('観測点の欠落: gameplay.spawn.allowedAt（担当: HW-1 / U-NIGHT）')
  const value = await observe<unknown>(page, 'gameplay.spawn.allowedAt')
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error('Invalid observation: gameplay.spawn.allowedAt must be non-negative seconds')
  }
  return value
}

test('first night and sunset warning meet their timing limits', { tag: ['@ux:7', '@measured'] }, async ({ page }, testInfo) => {
  await clearDatabase(page)
  await startGameSession(page, 'ux-07-first-night')
  await page.waitForFunction(() => document.body.getAttribute('data-mc-compose-route') === 'session'
    && Number(document.body.getAttribute('data-frames')) > 0)
  const startedAt = performance.now()
  await lockPointer(page)
  const warning = page.getByText(/日没まで\s*\d+:\d{2}/).first()
  let warningSeconds: number | undefined
  while (performance.now() - startedAt < 600_000) {
    if (warningSeconds === undefined && await warning.isVisible()) warningSeconds = (performance.now() - startedAt) / 1000
    await page.waitForTimeout(Math.min(250, Math.max(0, 600_000 - (performance.now() - startedAt))))
  }
  testInfo.annotations.push({ type: 'status-value', description: `警告 ${String(warningSeconds ?? '表示なし')} 秒・湧き時刻の観測なし` })
  testInfo.annotations.push({ type: 'status-threshold', description: '警告・湧き 480 秒以上・警告は湧きの 30 秒以上前' })
  const allowedAt = await readSpawnAllowedAt(page)
  const qaCommands = await page.evaluate(() => (window.__NERIMA_GAMES_QA__ as { stateChangingQaCommands: number } | undefined)?.stateChangingQaCommands)
  testInfo.annotations.push({ type: 'status-value', description: `警告 ${String(warningSeconds ?? '表示なし')} 秒・湧き ${String(allowedAt)} 秒` })
  testInfo.annotations.push({ type: 'qa-state-changes', description: String(qaCommands) })
  expect(warningSeconds, 'Missing observation: sunset warning').toBeDefined()
  expect(warningSeconds!).toBeGreaterThanOrEqual(480)
  expect(allowedAt).toBeGreaterThanOrEqual(480)
  expect(allowedAt - warningSeconds!).toBeGreaterThanOrEqual(30)
  expect(qaCommands).toBe(0)
})

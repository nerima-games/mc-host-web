import { expect, test } from '@playwright/test'
import { startGameSession } from './helpers/session'
import { E2E_PERF_DEBUG_BASE_URL } from '../playwright.config'

test.use({ baseURL: E2E_PERF_DEBUG_BASE_URL })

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

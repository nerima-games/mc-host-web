import { test } from '@playwright/test'
import { netherPortal } from '../drivers/stages/j10-nether-portal'
import { runSection } from '../drivers/stages/section'

/**
 * The player sits out the night in a hole and builds in the morning, so this does not show that a
 * portal can be built outside at night. The journey in 40-gameplay-journeys.md does not ask for that.
 */
test('J10 ネザーへの門', { tag: '@journey:J10' }, async ({ page }, testInfo) => {
  await runSection(page, testInfo, netherPortal)
})

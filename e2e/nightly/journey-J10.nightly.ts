import { test } from '@playwright/test'
import { netherPortal } from '../drivers/stages/j10-nether-portal'
import { runSection } from '../drivers/stages/section'

test('J10 ネザーへの門', { tag: '@journey:J10' }, async ({ page }, testInfo) => {
  await runSection(page, testInfo, netherPortal)
})

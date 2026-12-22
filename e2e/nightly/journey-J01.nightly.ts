import { test } from '@playwright/test'
import { firstLog } from '../drivers/stages/j01-first-log'
import { runSection } from '../drivers/stages/section'

test('J1 最初の原木', { tag: '@journey:J01' }, async ({ page }, testInfo) => {
  await runSection(page, testInfo, firstLog)
})

import { test } from '@playwright/test'
import { homecoming } from '../drivers/stages/j16-return'
import { runSection } from '../drivers/stages/section'

test('J16 帰還', { tag: '@journey:J16' }, async ({ page }, testInfo) => {
  await runSection(page, testInfo, homecoming)
})

import { test } from '@playwright/test'
import { stronghold } from '../drivers/stages/j13-stronghold'
import { runSection } from '../drivers/stages/section'

test('J13 エンダーアイと要塞', { tag: '@journey:J13' }, async ({ page }, testInfo) => {
  await runSection(page, testInfo, stronghold)
})

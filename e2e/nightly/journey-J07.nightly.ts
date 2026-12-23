import { test } from '@playwright/test'
import { bed } from '../drivers/stages/j07-bed'
import { runSection } from '../drivers/stages/section'

test('J7 ベッド', { tag: '@journey:J07' }, async ({ page }, testInfo) => {
  await runSection(page, testInfo, bed)
})

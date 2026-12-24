import { test } from '@playwright/test'
import { dragon } from '../drivers/stages/j15-dragon'
import { runSection } from '../drivers/stages/section'

test('J15 竜', { tag: '@journey:J15' }, async ({ page }, testInfo) => {
  await runSection(page, testInfo, dragon)
})

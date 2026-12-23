import { test } from '@playwright/test'
import { iron } from '../drivers/stages/j08-iron'
import { runSection } from '../drivers/stages/section'

test('J8 鉄', { tag: '@journey:J08' }, async ({ page }, testInfo) => {
  await runSection(page, testInfo, iron)
})

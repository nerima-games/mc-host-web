import { test } from '@playwright/test'
import { firstNight } from '../drivers/stages/j06-first-night'
import { runSection } from '../drivers/stages/section'

test('J6 最初の夜', { tag: '@journey:J06' }, async ({ page }, testInfo) => {
  await runSection(page, testInfo, firstNight)
})

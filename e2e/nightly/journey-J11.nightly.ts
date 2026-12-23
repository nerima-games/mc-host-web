import { test } from '@playwright/test'
import { blazes } from '../drivers/stages/j11-blazes'
import { runSection } from '../drivers/stages/section'

test('J11 要塞とブレイズ', { tag: '@journey:J11' }, async ({ page }, testInfo) => {
  await runSection(page, testInfo, blazes)
})

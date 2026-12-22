import { test } from '@playwright/test'
import { stoneTools } from '../drivers/stages/j04-stone-tools'
import { runSection } from '../drivers/stages/section'

test('J4 石の道具', { tag: '@journey:J04' }, async ({ page }, testInfo) => {
  await runSection(page, testInfo, stoneTools)
})

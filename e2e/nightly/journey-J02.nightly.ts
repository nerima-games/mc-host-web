import { test } from '@playwright/test'
import { craftingTable } from '../drivers/stages/j02-crafting-table'
import { runSection } from '../drivers/stages/section'

test('J2 板材と作業台', { tag: '@journey:J02' }, async ({ page }, testInfo) => {
  await runSection(page, testInfo, craftingTable)
})

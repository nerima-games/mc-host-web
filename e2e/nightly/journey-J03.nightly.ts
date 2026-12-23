import { test } from '@playwright/test'
import { woodenPickaxe } from '../drivers/stages/j03-wooden-pickaxe'
import { runSection } from '../drivers/stages/section'

test('J3 木のツルハシ', { tag: '@journey:J03' }, async ({ page }, testInfo) => {
  await runSection(page, testInfo, woodenPickaxe)
})

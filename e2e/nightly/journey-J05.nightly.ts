import { test } from '@playwright/test'
import { food } from '../drivers/stages/j05-food'
import { runSection } from '../drivers/stages/section'

test('J5 食べ物', { tag: '@journey:J05' }, async ({ page }, testInfo) => {
  await runSection(page, testInfo, food)
})

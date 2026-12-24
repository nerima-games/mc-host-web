import { test } from '@playwright/test'
import { enderPearls } from '../drivers/stages/j12-ender-pearls'
import { runSection } from '../drivers/stages/section'

test('J12 エンダーパール', { tag: '@journey:J12' }, async ({ page }, testInfo) => {
  await runSection(page, testInfo, enderPearls)
})

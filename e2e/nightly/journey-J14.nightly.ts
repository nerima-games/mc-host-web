import { test } from '@playwright/test'
import { endPortal } from '../drivers/stages/j14-end-portal'
import { runSection } from '../drivers/stages/section'

test('J14 エンドポータル', { tag: '@journey:J14' }, async ({ page }, testInfo) => {
  await runSection(page, testInfo, endPortal)
})

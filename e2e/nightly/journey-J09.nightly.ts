import { test } from '@playwright/test'
import { diamondsAndObsidian } from '../drivers/stages/j09-diamonds-obsidian'
import { runSection } from '../drivers/stages/section'

test('J9 ダイヤと黒曜石', { tag: '@journey:J09' }, async ({ page }, testInfo) => {
  await runSection(page, testInfo, diamondsAndObsidian)
})

import { expect, test } from '@playwright/test'
import { lockPointer } from '../drivers/input'
import { observe } from '../drivers/observe'
import { openFixture } from '../helpers/open-fixture'

test('fall death shows its cause and coordinates and the player recovers their items', { tag: ['@ux:9', '@measured'] }, async ({ page }, testInfo) => {
  await openFixture(page, 'F01')
  await lockPointer(page)
  const state = await observe<{ mode: string; dimension: string; dead: boolean }>(page, 'gameplay.snapshot')
  expect(state.mode).toBe('survival')
  expect(state.dimension).toBe('overworld')
  expect(state.dead).toBe(false)
  const qaCommands = await page.evaluate(() => (window.__NERIMA_GAMES_QA__ as { stateChangingQaCommands: number } | undefined)?.stateChangingQaCommands)
  testInfo.annotations.push({ type: 'status-value', description: '落下と回収は未実行。死亡地点の方角・距離の観測は未確認' })
  testInfo.annotations.push({ type: 'status-threshold', description: '死因・座標が可視・300 秒以内に回収' })
  testInfo.annotations.push({ type: 'qa-state-changes', description: String(qaCommands) })
  expect(qaCommands).toBe(0)
  throw new Error('観測点の欠落: 死亡地点の方角・距離を確認できない（担当: HW-1 / S2-D2）。落下と回収の経路は未実装')
})

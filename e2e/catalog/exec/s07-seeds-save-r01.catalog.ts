import { expect } from '@playwright/test'

import { newWorldSpawn } from '../../../test/helpers/new-world-spawn'
import { test } from '../cases/measured'
import { readSave } from './read-save'
import { openScene } from './save-fixture'
import { waitForWorld } from './sky-scene'

for (let seed = 1; seed <= 1_000; seed += 1) {
  test(`R-01 save and reload, seed ${String(seed)}`, { tag: '@catalog:t4/R-01' }, async ({ page }) => {
    const { x, y, z } = await newWorldSpawn(seed)
    await openScene(page, 'F01', { state: { seed, player: { feetPosition: { x, y, z }, yawRadians: 0, pitchRadians: 0 } } })
    await waitForWorld(page)
    const before = await readSave(page)
    await page.reload()
    await waitForWorld(page)
    const after = await readSave(page)
    expect(after.state.seed).toBe(seed)
    for (const axis of ['x', 'y', 'z'] as const) {
      expect(after.state.player.feetPosition[axis], axis).toBeCloseTo(before.state.player.feetPosition[axis], 1)
    }
    expect(after.state.vitals.healthPoints).toBe(before.state.vitals.healthPoints)
  })
}

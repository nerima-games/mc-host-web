import { readFile } from 'node:fs/promises'
import path from 'node:path'

import { expect } from '@playwright/test'

import type { SessionState } from '../../../../apps/web/session-persistence'
import { savedWorld } from '../../../../test/fixtures/catalog-save'
import { observe } from '../../../drivers/observe'
import { readFixture } from '../../../helpers/open-fixture'
import { approvedBaseline, compareImages, MAX_DIFFERENCE } from '../../../screens/compare'
import { test } from '../../cases/measured'
import { openScene } from '../save-fixture'

test.use({ viewport: { width: 640, height: 360 } })

const floor = Array.from({ length: 225 }, (_, index) => ({
  dimension: 'overworld' as const,
  at: { x: 1 + index % 15, y: 199, z: 1 + Math.floor(index / 15) },
  block: 'stone' as const,
}))

for (const scenario of [
  { health: 20, full: 10, half: 0, empty: 0 },
  { health: 10, full: 5, half: 0, empty: 5 },
  { health: 1, full: 0, half: 1, empty: 9 },
] as const) {
  test(`H-01 ${scenario.health} health is shown as hearts`, { tag: ['@catalog:t1/H-01'] }, async ({ page }) => {
    const base = readFixture('F01')
    const { state } = savedWorld(base.records, base.sessionId)
    await openScene(page, 'F01', {
      blocks: floor,
      state: {
        player: { feetPosition: { x: 8.5, y: 200, z: 8.5 }, yawRadians: 0, pitchRadians: 0 },
        vitals: { ...state.vitals, healthPoints: scenario.health, hungerPoints: 10, saturation: 0 } as SessionState['vitals'],
      },
    })
    const snapshot = await observe<{ readonly vitals: { readonly healthPoints: number } }>(page, 'gameplay.snapshot')
    expect(snapshot.vitals.healthPoints).toBe(scenario.health)
    const row = page.locator('[data-mx-ui="heart-row"]')
    await expect(row).toBeVisible()
    for (const [kind, count] of [['full', scenario.full], ['half', scenario.half], ['empty', scenario.empty]] as const) {
      await expect(row.locator(`[data-hud-icon="health-${kind}"]`)).toHaveCount(count)
    }
    const name = `H-01-health-${String(scenario.health)}`
    const image = await row.screenshot()
    await test.info().attach(`${name}.png`, { body: image, contentType: 'image/png' })
    const directory = path.join('e2e', 'catalog', 'exec', 't1', 'baselines', 's01-survival')
    const [baseline, approvals] = await Promise.all([`${name}.png`, 'approvals.json'].map((file) => readFile(path.join(directory, file)).catch(() => undefined)))
    const approval = baseline === undefined || approvals === undefined ? undefined : approvedBaseline(JSON.parse(approvals.toString('utf8')), name, baseline)
    expect(approval, `${name}: no approved baseline`).toBeDefined()
    if (approval !== undefined && baseline !== undefined) expect(compareImages(image, baseline).fraction).toBeLessThanOrEqual(MAX_DIFFERENCE)
  })
}

import { expect, type Page } from '@playwright/test'

import type { SessionState } from '../../../../apps/web/session-persistence'
import { savedWorld } from '../../../../test/fixtures/catalog-save'
import { observe } from '../../../drivers/observe'
import { readFixture } from '../../../helpers/open-fixture'
import { waitForSimulationProgress } from '../../../helpers/simulation-wait'
import { test } from '../../cases/measured'
import { openScene } from '../save-fixture'
import { waitForWorld } from '../sky-scene'

type Snapshot = {
  readonly dead: boolean
  readonly vitals: { readonly healthPoints: number }
  readonly environmentalContact: { readonly simulationElapsedSecs: number }
}

const snapshot = (page: Page): Promise<Snapshot> => observe<Snapshot>(page, 'gameplay.snapshot')
const floor = Array.from({ length: 225 }, (_, index) => ({
  dimension: 'overworld' as const,
  at: { x: 1 + index % 15, y: 199, z: 1 + Math.floor(index / 15) },
  block: 'stone' as const,
}))

for (const scenario of [
  { difficulty: 'peaceful', start: 20, health: 20, dead: false },
  { difficulty: 'easy', start: 11, health: 10, dead: false },
  { difficulty: 'normal', start: 2, health: 1, dead: false },
  { difficulty: 'hard', start: 1, health: 0, dead: true },
] as const) {
  test(`H-05 starvation on ${scenario.difficulty}`, { tag: ['@catalog:t1/H-05'] }, async ({ page }) => {
    const base = readFixture('F01')
    const { state } = savedWorld(base.records, base.sessionId)
    await openScene(page, 'F01', {
      difficulty: scenario.difficulty,
      blocks: floor,
      state: {
        player: { feetPosition: { x: 8.5, y: 200, z: 8.5 }, yawRadians: 0, pitchRadians: 0 },
        vitals: { ...state.vitals, healthPoints: scenario.start, hungerPoints: 0, saturation: 0, exhaustion: 0 } as SessionState['vitals'],
      },
    })
    await waitForWorld(page)
    const deadline = (await snapshot(page)).environmentalContact.simulationElapsedSecs + 12
    const result = await waitForSimulationProgress(page, async () => ({
      frames: Number(await page.locator('body').getAttribute('data-frames')),
      value: await snapshot(page),
    }), (value) => value.dead || value.environmentalContact.simulationElapsedSecs >= deadline, { description: '12 simulated seconds of starvation' })
    expect(result.dead).toBe(scenario.dead)
    expect(result.vitals.healthPoints).toBe(scenario.health)
  })
}

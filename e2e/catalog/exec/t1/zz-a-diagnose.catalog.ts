import { expect } from '@playwright/test'
import { StatusEffectStateSchema } from '@nerima-games/mx-gameplay'
import { Schema } from 'effect'

import { savedWorld } from '../../../../test/fixtures/catalog-save'
import { readFixture } from '../../../helpers/open-fixture'
import { test } from '../../cases/measured'
import { openScene } from '../save-fixture'

const G = 200
for (const [name, lava, effect, x] of [
  ['one cell under the body', [[8, 8]], true, 8.5],
  ['one cell under the body, no effect', [[8, 8]], false, 8.5],
  ['one cell away from the body', [[8, 4]], false, 8.5],
  ['a channel', Array.from({ length: 36 }, (_, i) => [7 + (i % 3), Math.floor(i / 3)]), true, 8.5],
  ['a channel, body beside it', Array.from({ length: 36 }, (_, i) => [7 + (i % 3), Math.floor(i / 3)]), true, 3.5],
] as const) {
  test(`diagnose lava: ${name}`, async ({ page }) => {
    const errors: Promise<string>[] = []
    page.on('console', (message) => {
      if (message.type() !== 'error') return
      errors.push(Promise.all(message.args().map((arg) => arg.evaluate((value: unknown) =>
        typeof value === 'string' ? value : `${String(value)} ${JSON.stringify(value)} ${String((value as Error).stack).slice(0, 600)}`))).then((parts) => parts.join(' | ')))
    })
    const base = readFixture('F01')
    const { state } = savedWorld(base.records, base.sessionId)
    const floor = Array.from({ length: 256 }, (_, i) => ({ dimension: 'overworld' as const, at: { x: i % 16, y: G - 1, z: Math.floor(i / 16) }, block: 'stone' as const }))
    await openScene(page, 'F01', {
      slots: [],
      blocks: [...floor, ...lava.map(([lx, lz]) => ({ dimension: 'overworld' as const, at: { x: lx!, y: G, z: lz! }, block: 'lava' as const }))],
      state: {
        player: { feetPosition: { x, y: G, z: 8.5 }, yawRadians: 0, pitchRadians: 0 },
        time: { ...state.time, ticks: 6000 },
        ...(effect ? { statusEffects: Schema.decodeUnknownSync(StatusEffectStateSchema)({ effects: [{ type: 'fire_resistance', amplifier: 0, remainingSecs: 600, pulseClockSecs: 0 }] }) } : {}),
      },
    })
    await page.waitForTimeout(8_000)
    const seen = `boot=${String(await page.locator('body').getAttribute('data-mc-compose-boot'))} frames=${String(await page.locator('body').getAttribute('data-frames'))}\n${(await Promise.all(errors)).join('\n')}`
    expect(seen).toBe('')
  })
}

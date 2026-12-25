import { expect, type Page } from '@playwright/test'

import { test } from './catalog/cases/measured'
import { callQa, callQaWithFrames } from './helpers/qa'
import { startGameSession } from './helpers/session'
import { waitForSimulationProgress } from './helpers/simulation-wait'

type Snapshot = {
  readonly fall: { readonly grounded: boolean }
  readonly entities: ReadonlyArray<{ readonly id: string }>
  readonly inventory: { readonly slots: ReadonlyArray<{ readonly item: string; readonly count: number } | null> }
}

const debug = <A>(page: Page, operation: string, input: unknown): Promise<A> => page.evaluate(async ([name, value]) => {
  const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as {
    readonly dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ _tag: string; value?: unknown; error?: unknown }>
  }
  const result = await qa.dispatch('world.debug', name as string, value)
  if (result._tag === 'Failure') throw new Error(`world.debug.${String(name)}: ${JSON.stringify(result.error)}`)
  return result.value
}, [operation, input] as const) as Promise<A>

test('a slain cow drops beef that the player picks up', { tag: '@ledger:survival/drops' }, async ({ page }) => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  const beef = async () => (await callQa<Snapshot>(page, 'gameplay.snapshot')).inventory.slots.reduce(
    (total, stack) => total + (stack?.item === 'beef' ? stack.count : 0), 0)

  // The fixture pose looks straight down, so a cow spawned in the player's own cell is under the crosshair.
  await callQa(page, 'gameplay.seedSmokeGroundingEncounter')
  await waitForSimulationProgress(
    page,
    () => callQaWithFrames<Snapshot>(page, 'gameplay.snapshot'),
    (current) => current.fall.grounded,
    { description: 'player stands on the pen floor' },
  )
  for (const [x, z] of [[7, 8], [9, 8], [8, 7], [8, 9]] as const) {
    // Two high: an animal sharing the player's cell climbs a one-block wall and leaves the crosshair.
    for (const y of [64, 65]) await debug(page, 'setBlock', { block: 'stone', x, y, z })
  }
  await debug(page, 'give', { item: 'wooden_sword', count: 1 })
  // Strength III makes one full-strength sword hit outdo the ten health a spawned cow has.
  await debug(page, 'setStatusEffects', {
    effects: [{ type: 'strength', remainingSecs: 120, pulseClockSecs: 0, amplifier: 2 }],
  })
  await page.locator('#game-canvas').hover()
  await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('#game-canvas')!
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => canvas })
    document.dispatchEvent(new Event('pointerlockchange'))
  })
  const cow = await debug<{ readonly id: string }>(page, 'spawn', { kind: 'cow', x: 0, y: 0, z: 0 })
  expect(await beef()).toBe(0)
  await page.mouse.down({ button: 'left' })
  await page.waitForTimeout(250)
  await page.mouse.up({ button: 'left' })

  await expect.poll(async () => (await callQa<Snapshot>(page, 'gameplay.snapshot')).entities.some(({ id }) => id === cow.id))
    .toBe(false)
  // The drop lands in the player's own cell, within pickup reach.
  await expect.poll(beef).toBeGreaterThan(0)
})

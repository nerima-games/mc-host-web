import { expect } from '@playwright/test'
import { createServer, type ViteDevServer } from 'vite'

import { E2E_DEV_BASE_URL, E2E_DEV_PORT } from '../../../playwright.config'
import { test } from '../cases/measured'
import type { Levels, SoundPage } from '../../../test/helpers/sound-page'

/**
 * Catalog case t3/X-17: every sound effect from the left, the right and behind, at three
 * volumes. The game has no way to put a chosen sound at a chosen place, so an empty page
 * runs the game's own audio code and measures what each speaker would get.
 */

const DISTANCE_BLOCKS = 6
const DIRECTIONS = {
  left: { right: -DISTANCE_BLOCKS, behind: 0 },
  right: { right: DISTANCE_BLOCKS, behind: 0 },
  behind: { right: 0, behind: DISTANCE_BLOCKS },
} as const
const VOLUMES = [1, 0.5, 0.25] as const

/** The weather code plays these two itself, with its own loop and panning. */
const PLAYED_BY_WEATHER: ReadonlySet<string> = new Set(['rainAmbient', 'thunderClap'])
/** Java Edition plays these at the player or without a place, so no direction applies. */
const AT_THE_PLAYER: ReadonlySet<string> = new Set([
  'playerHurt', 'inventoryOpen', 'inventoryClose', 'itemPickup', 'levelUp', 'achievementUnlock',
])

/** How much louder the near speaker must be, and how close two equal ones must be. */
const NEAR_SPEAKER_RATIO = 1.2
const EQUAL_WITHIN = 0.05
const VOLUME_WITHIN = 0.1

type SoundWindow = Window & { __s14?: SoundPage }

let server: ViteDevServer
test.beforeAll(async () => {
  server = await createServer({ server: { host: '127.0.0.1', port: E2E_DEV_PORT, strictPort: true } })
  await server.listen()
})
test.afterAll(async () => { await server.close() })

const near = (actual: number, expected: number, within: number): boolean => Math.abs(actual - expected) <= expected * within

test('X-17 every sound effect keeps its direction and volume', { tag: ['@catalog:t3/X-17'] }, async ({ page }) => {
  await page.route(`${E2E_DEV_BASE_URL}/s14`, (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>s14</title><button>start</button>' }))
  await page.goto(`${E2E_DEV_BASE_URL}/s14`)
  await page.addScriptTag({ type: 'module', url: '/test/helpers/sound-page.ts' })
  await expect(page.locator('body')).toHaveAttribute('data-s14', 'loaded', { timeout: 60_000 })
  await page.getByRole('button').click()
  await expect(page.locator('body')).toHaveAttribute('data-s14', 'ready', { timeout: 60_000 })

  const cues = await page.evaluate(() => (window as SoundWindow).__s14!.cues)
  const defects: string[] = []
  let checked = 0
  for (const cue of cues.filter((name) => !PLAYED_BY_WEATHER.has(name))) {
    for (const [direction, at] of Object.entries(DIRECTIONS)) {
      let loudest: number | undefined
      for (const volume of VOLUMES) {
        const { left, right }: Levels = await page.evaluate(
          ([name, x, z, level]) => (window as SoundWindow).__s14!.measure(name, x, z, level),
          [cue, at.right, at.behind, volume] as const,
        )
        checked += 1
        const heard = `${cue} from the ${direction} at volume ${String(volume)}: left ${left.toFixed(5)}, right ${right.toFixed(5)}`
        const total = Math.hypot(left, right)
        if (total === 0) {
          defects.push(`${heard}: silent`)
          continue
        }
        const placed = AT_THE_PLAYER.has(cue) || direction === 'behind'
          ? near(left, right, EQUAL_WITHIN)
          : direction === 'left' ? left > right * NEAR_SPEAKER_RATIO : right > left * NEAR_SPEAKER_RATIO
        if (!placed) defects.push(`${heard}: wrong direction`)
        loudest ??= total
        if (!near(total, loudest * volume, VOLUME_WITHIN)) defects.push(`${heard}: ${total.toFixed(5)} in all, not ${(loudest * volume).toFixed(5)}`)
      }
    }
  }
  test.info().annotations.push({ type: 'catalog-checked', description: `${String(checked)} checks, ${String(defects.length)} failed` })
  expect(defects, `${String(defects.length)} defects in ${String(checked)} plays`).toEqual([])
  test.skip(true, `checked ${String(checked)}, none failed; not checked: ${[...PLAYED_BY_WEATHER].join(' and ')}, which the weather code plays by another path`)
})

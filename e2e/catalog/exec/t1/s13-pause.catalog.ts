import { expect, type Page } from '@playwright/test'

import { T1_SAVE_HISTORY_KEY, type SaveEvent } from '../../../../apps/web/qa-t1-history'
import { ensurePointerLock } from '../../../drivers/navigate'
import { observe } from '../../../drivers/observe'
import { waitForSimulationProgress } from '../../../helpers/simulation-wait'
import { openWorldList, playWorld, worldRow } from '../../../helpers/title'
import { test } from '../../cases/measured'
import { openScene } from '../save-fixture'
import { waitForWorld } from '../sky-scene'

type History = { readonly saves: ReadonlyArray<SaveEvent>; readonly saveOverflow: boolean }
type Position = { readonly x: number; readonly y: number; readonly z: number }
type Snapshot = { readonly pose: { readonly feetPosition: Position } }
const distance = (a: Position, b: Position): number => Math.hypot(a.x - b.x, a.z - b.z)
const history = (page: Page): Promise<History> => observe<History>(page, 'persistence.t1History')
const position = async (page: Page): Promise<Position> => (await observe<Snapshot>(page, 'gameplay.snapshot')).pose.feetPosition

test('T-02 pause, settings and save and quit persist the played position', { tag: ['@catalog:t1/T-02'] }, async ({ page }) => {
  const floor = Array.from({ length: 225 }, (_, i) => ({ dimension: 'overworld' as const, at: { x: 1 + i % 15, y: 199, z: 1 + Math.floor(i / 15) }, block: 'stone' as const }))
  await openScene(page, 'F01', {
    blocks: floor,
    state: { player: { feetPosition: { x: 8.5, y: 200, z: 8.5 }, yawRadians: 0, pitchRadians: 0 } },
  }, { t1History: true })
  await waitForWorld(page)
  await ensurePointerLock(page)
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('pause-overlay')).toBeVisible()
  await page.getByTestId('options-button').click()
  await expect(page.getByTestId('settings-root')).toBeVisible()
  await page.locator('[data-settings-close]').click()
  await page.getByTestId('resume-button').click()
  await expect(page.getByTestId('pause-overlay')).toBeHidden()
  await ensurePointerLock(page)

  const initial = await position(page)
  await page.keyboard.down('KeyW')
  try {
    await waitForSimulationProgress(page, async () => ({ frames: Number(await page.locator('body').getAttribute('data-frames')), value: await position(page) }),
      (value) => distance(value, initial) > 2, { description: 'the player walks two blocks', backstopMs: 120_000 })
  } finally { await page.keyboard.up('KeyW') }
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('pause-overlay')).toBeVisible()
  const played = await position(page)
  const before = await history(page)
  expect(before.saveOverflow).toBe(false)
  await page.getByTestId('save-quit-button').click()
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-route', 'title')
  const trace = await page.evaluate((key) => JSON.parse(sessionStorage.getItem(key) ?? 'null') as History | null, T1_SAVE_HISTORY_KEY)
  expect(trace).not.toBeNull()
  expect(trace!.saveOverflow).toBe(false)
  const events = trace!.saves.slice(before.saves.length)
  const exit = events.find((event) => event.trigger === 'exit' && event.phase === 'start')
  expect(exit, 'save-and-quit starts a save').toBeDefined()
  const publication = events.findIndex((event) => event.id === exit!.id && event.trigger === 'exit' && event.phase === 'published')
  expect(publication, 'the save awaited by save-and-quit publishes the world').toBeGreaterThanOrEqual(0)
  const finished = events.findIndex((event) => event.id === exit!.id && event.trigger === 'exit' && event.phase === 'success')
  expect(finished, 'save-and-quit completes after the publication').toBeGreaterThan(publication)
  await openWorldList(page)
  await playWorld(worldRow(page, 'F01 First Steps'))
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-route', 'session')
  await waitForWorld(page)
  expect(distance(await position(page), played), 'reopened position').toBeLessThan(0.5)
})

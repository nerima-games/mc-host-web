import { expect, type Page } from '@playwright/test'
import { catalogTags, test } from './catalog/cases/measured'

import { callQa, callQaWithFrames } from './helpers/qa'
import { clearDatabase } from './helpers/database'
import { startGameSession } from './helpers/session'
import { waitForSimulationProgress } from './helpers/simulation-wait'

const CATALOG_TAGS = catalogTags('sticky-piston')
const STICKY_PISTON_BLOCK_ID = 126

type PistonSnapshot = {
  active: boolean
  lever: number | null
  piston: number | null
  near: number | null
  far: number | null
}

// Redstone signal propagation from the lever to the piston runs on the
// simulation's own tick schedule, not on wall-clock time — the same reason
// waitForSimulationProgress exists for every other multi-tick wait in this
// suite (see e2e/helpers/simulation-wait.ts). A bare expect.poll here falls
// back to Playwright's default 5s real-time budget, which is exactly the
// wall-clock assumption that gets violated under host contention.
const pistonSnapshotWithFrames = (page: Page): Promise<{ frames: number; value: PistonSnapshot }> =>
  callQaWithFrames(page, 'gameplay.stickyPistonSnapshot')

const grantPointerLock = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    const canvas = document.querySelector('#game-canvas')
    if (canvas === null) throw new Error('Game canvas is unavailable')
    Object.defineProperty(document, 'pointerLockElement', {
      configurable: true,
      get: () => canvas,
    })
    document.dispatchEvent(new Event('pointerlockchange'))
  })
}

const useTargetedBlock = async (page: Page): Promise<void> => {
  await page.mouse.down({ button: 'right' })
  await page.waitForTimeout(50)
  await page.mouse.up({ button: 'right' })
}

// FIXED (was the interaction-never-registers cluster): seedStickyPistonEncounter
// restored the player to QA_IGNITION_POSE without setting
// QA_IGNITION_FLOOR_BLOCK under their feet, so the player free-fell for the
// whole encounter (the same omission fixed once before for a sibling
// fixture, see main.ts's other QA_IGNITION_FLOOR_BLOCK call sites). The
// input queue and use-action dispatch were never at fault — probe logging
// showed useTriggered firing correctly on every click; requestTargetedBlockUse
// simply found nothing along the raycast once eye height had drifted a
// block or more between the two clicks. Fixed in seedStickyPistonEncounter.
test('a lever extends and retracts a sticky piston through normal play input', { tag: CATALOG_TAGS }, async ({ page }) => {
  const consoleErrors: Array<string> = []
  const pageErrors: Array<string> = []
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => pageErrors.push(`${error.name}: ${error.message}`))

  await clearDatabase(page)
  await startGameSession(page, 'sticky-piston-e2e')
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  expect(await callQa<PistonSnapshot>(page, 'gameplay.seedStickyPistonEncounter')).toEqual({
    active: false,
    lever: 76,
    piston: STICKY_PISTON_BLOCK_ID,
    near: 2,
    far: 0,
  })

  const canvas = page.locator('#game-canvas')
  await canvas.hover()
  await grantPointerLock(page)
  await useTargetedBlock(page)
  await waitForSimulationProgress(
    page,
    () => pistonSnapshotWithFrames(page),
    (snapshot) => (
      snapshot.active === true
      && snapshot.lever === 76
      && snapshot.piston === STICKY_PISTON_BLOCK_ID
      && snapshot.near === 85
      && snapshot.far === 2
    ),
    { description: 'sticky piston extends' },
  )

  await useTargetedBlock(page)
  await waitForSimulationProgress(
    page,
    () => pistonSnapshotWithFrames(page),
    (snapshot) => (
      snapshot.active === false
      && snapshot.lever === 76
      && snapshot.piston === STICKY_PISTON_BLOCK_ID
      && snapshot.near === 2
      && snapshot.far === 0
    ),
    { description: 'sticky piston retracts' },
  )

  expect(consoleErrors).toEqual([])
  expect(pageErrors).toEqual([])
})

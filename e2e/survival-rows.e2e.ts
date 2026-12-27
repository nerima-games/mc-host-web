import { expect, type Page } from '@playwright/test'
import { sealSaveEnvelope, type SaveEnvelope } from '@nerima-games/mc-save'
import { Result } from 'effect'
import { test } from './catalog/cases/measured'

import { callQa, callQaWithFrames } from './helpers/qa'
import { startGameSession } from './helpers/session'
import { waitForSimulationProgress } from './helpers/simulation-wait'
import type { NutritionSnapshot } from './helpers/regeneration'

const BED_BLOCK_ID = 112
const STONE_BLOCK_ID = 2

type Position = { readonly x: number; readonly y: number; readonly z: number }
type GameplaySnapshot = {
  readonly dimension: string
  readonly dead: boolean
  readonly pose: { readonly feetPosition: Position }
  readonly target: { readonly position: Position; readonly block: number | null }
  readonly vitals: NutritionSnapshot & { readonly healthPoints: number }
  readonly fall: { readonly grounded: boolean }
  readonly environmentalContact: { readonly simulationElapsedSecs: number }
}

const snapshot = (page: Page): Promise<GameplaySnapshot> => callQa(page, 'gameplay.snapshot')

const snapshotWithFrames = (page: Page): Promise<{ frames: number; value: GameplaySnapshot }> =>
  callQaWithFrames(page, 'gameplay.snapshot')

const until = (page: Page, description: string, done: (current: GameplaySnapshot) => boolean) =>
  waitForSimulationProgress(page, () => snapshotWithFrames(page), done, { description })

// Each hunger point, saturation first, absorbs 4 exhaustion, so this only grows.
const exhaustionSpent = (before: NutritionSnapshot, current: NutritionSnapshot): number =>
  4 * (before.saturation + before.hungerPoints - current.saturation - current.hungerPoints)
  + current.exhaustion - before.exhaustion

const horizontalDistance = (a: Position, b: Position): number => Math.hypot(a.x - b.x, a.z - b.z)

const grantPointerLock = async (page: Page): Promise<void> => {
  await page.locator('#game-canvas').hover()
  await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('#game-canvas')
    if (canvas === null) throw new Error('missing game canvas')
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => canvas })
    document.dispatchEvent(new Event('pointerlockchange'))
  })
}

const startRunningGame = async (page: Page, sessionId: string): Promise<void> => {
  await startGameSession(page, sessionId)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
}

// Reaching an empty hunger bar by play takes hundreds of jumps, so the saved session is
// rewritten while no game document is open, and the host then loads it as any other save.
const emptySavedHunger = async (page: Page, sessionId: string): Promise<void> => {
  await callQa(page, 'persistence.flush')
  const resetDocument = '/__e2e__/empty-hunger'
  await page.route(`**${resetDocument}`, (route) => route.fulfill({
    status: 200,
    contentType: 'text/html',
    body: '<!doctype html><title>Empty hunger</title>',
  }), { times: 1 })
  await page.goto(resetDocument)
  await page.evaluate((id) => localStorage.removeItem(`tsumiki-lands:unload-journal:${id}`), sessionId)

  const key = `mc-compose/session/${encodeURIComponent(sessionId)}/head`
  const record = await page.evaluate((recordKey) => new Promise<unknown>((resolve, reject) => {
    const open = indexedDB.open('tsumiki-lands')
    open.addEventListener('error', () => reject(open.error), { once: true })
    open.addEventListener('success', () => {
      const request = open.result.transaction('saves').objectStore('saves').get(recordKey)
      request.addEventListener('error', () => reject(request.error), { once: true })
      request.addEventListener('success', () => {
        open.result.close()
        resolve(request.result)
      }, { once: true })
    }, { once: true })
  }), key) as { readonly envelope: SaveEnvelope }
  const { format, version, payload } = record.envelope
  const saved = payload as { readonly state: { readonly vitals: object } }
  const envelope = Result.getOrThrow(sealSaveEnvelope({
    format,
    version,
    payload: {
      ...saved,
      state: { ...saved.state, vitals: { ...saved.state.vitals, hungerPoints: 0, saturation: 0 } },
    },
  }))

  await page.evaluate((next) => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('tsumiki-lands')
    open.addEventListener('error', () => reject(open.error), { once: true })
    open.addEventListener('success', () => {
      const transaction = open.result.transaction('saves', 'readwrite')
      transaction.objectStore('saves').put(next)
      transaction.addEventListener('error', () => reject(transaction.error), { once: true })
      transaction.addEventListener('complete', () => {
        open.result.close()
        resolve()
      }, { once: true })
    }, { once: true })
  }), { ...record, envelope })
}

test('an empty hunger bar starves the player', { tag: ['@ledger:survival/hunger'] }, async ({ page }) => {
  const sessionId = 'hunger-starvation-e2e'
  await startRunningGame(page, sessionId)
  await callQa(page, 'gameplay.seedSmokeGroundingEncounter')
  await until(page, 'player settles on the flat QA floor', (current) => current.fall.grounded)
  await emptySavedHunger(page, sessionId)

  await startRunningGame(page, sessionId)
  const starving = await snapshot(page)
  expect(starving.vitals.hungerPoints).toBe(0)
  // A blow that does not kill records no cause, and normal difficulty stops starving at one
  // health, so starvation is identified by its cadence: one health every four simulated seconds.
  const first = await until(page, 'the first starvation tick', (current) =>
    current.vitals.healthPoints < starving.vitals.healthPoints)
  expect(first.vitals.healthPoints).toBe(starving.vitals.healthPoints - 1)
  const second = await until(page, 'the second starvation tick', (current) =>
    current.vitals.healthPoints < first.vitals.healthPoints)
  expect(second.vitals.healthPoints).toBe(first.vitals.healthPoints - 1)
  expect(second.vitals.hungerPoints).toBe(0)
  expect(
    second.environmentalContact.simulationElapsedSecs - first.environmentalContact.simulationElapsedSecs,
  ).toBeGreaterThan(3)
})

test('jumping, sprinting, and mining each spend hunger exhaustion', { tag: ['@ledger:survival/hunger'] }, async ({ page }) => {
  await startRunningGame(page, 'hunger-activity-e2e')
  await callQa(page, 'gameplay.seedSmokeGroundingEncounter')
  const settled = await until(page, 'player settles on the flat QA floor', (current) => current.fall.grounded)
  await grantPointerLock(page)

  await page.keyboard.down('Space')
  await until(page, 'jump leaves the floor', (current) => !current.fall.grounded)
  await page.keyboard.up('Space')
  const jumped = await until(page, 'jump lands', (current) => current.fall.grounded)
  expect(exhaustionSpent(settled.vitals, jumped.vitals)).toBeGreaterThan(0)

  await page.keyboard.down('ControlLeft')
  await page.keyboard.down('KeyW')
  const sprinted = await until(page, 'sprint covers three blocks', (current) =>
    horizontalDistance(jumped.pose.feetPosition, current.pose.feetPosition) > 3)
  await page.keyboard.up('KeyW')
  await page.keyboard.up('ControlLeft')
  expect(exhaustionSpent(jumped.vitals, sprinted.vitals)).toBeGreaterThan(0)

  await callQa(page, 'gameplay.seedCreativeBreakEncounter')
  const aimed = await callQa<GameplaySnapshot>(page, 'gameplay.setPose', STONE_BLOCK_ID)
  expect(aimed.target.block).toBe(STONE_BLOCK_ID)
  const canvas = page.locator('#game-canvas')
  const breaksBefore = Number(await canvas.getAttribute('data-breaks-requested'))
  const beforeMining = await snapshot(page)
  await page.mouse.down({ button: 'left' })
  await expect(canvas).toHaveAttribute('data-breaks-requested', String(breaksBefore + 1), { timeout: 30_000 })
  await page.mouse.up({ button: 'left' })
  const mined = await until(page, 'mining exhaustion is applied', (current) =>
    exhaustionSpent(beforeMining.vitals, current.vitals) > 0)
  expect(exhaustionSpent(beforeMining.vitals, mined.vitals)).toBeGreaterThan(0)
})

test('dying after sleeping in a bed respawns beside that bed', { tag: ['@ledger:survival/death-respawn'] }, async ({ page }) => {
  await startRunningGame(page, 'bed-respawn-e2e')
  const initialSpawn = (await callQa<GameplaySnapshot>(page, 'gameplay.respawn')).pose.feetPosition

  const bed = (await callQa<GameplaySnapshot>(page, 'gameplay.setPose', BED_BLOCK_ID)).target
  expect(bed.block).toBe(BED_BLOCK_ID)
  expect(horizontalDistance(initialSpawn, bed.position), 'the bed must be away from the world spawn').toBeGreaterThan(4)
  await callQa(page, 'gameplay.setWeather')
  await grantPointerLock(page)
  await page.locator('#game-canvas').click({ button: 'right' })
  const body = page.locator('body')
  await expect(body).toHaveAttribute('data-sleep-result', 'accepted')
  await expect(body).toHaveAttribute('data-sleep-result', 'morning-skipped', { timeout: 30_000 })

  await callQa(page, 'gameplay.enterNether')
  // A full hunger bar heals one health every half second between calls, so five four-point blows
  // can fall short of twenty.
  for (let hit = 0; hit < 10 && !(await snapshot(page)).dead; hit += 1) await callQa(page, 'gameplay.damage')
  await expect.poll(async () => (await snapshot(page)).dead).toBe(true)
  await page.locator('#hud-root').getByRole('button', { name: 'リスポーン' }).click()

  const respawned = await until(page, 'respawn', (current) => !current.dead)
  expect(respawned.dimension).toBe('overworld')
  expect(horizontalDistance(respawned.pose.feetPosition, bed.position)).toBeLessThan(3)
})

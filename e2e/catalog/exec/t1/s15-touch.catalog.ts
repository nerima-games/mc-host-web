import { expect, type CDPSession, type Page } from '@playwright/test'

import { observe } from '../../../drivers/observe'
import { waitForSimulationProgress } from '../../../helpers/simulation-wait'
import { test } from '../../cases/measured'
import { readSave } from '../read-save'
import { openScene } from '../save-fixture'
import { waitForWorld } from '../sky-scene'

test.use({ hasTouch: true, isMobile: true, viewport: { width: 844, height: 390 } })

type Point = { readonly x: number; readonly y: number }
type Snapshot = {
  readonly pose: { readonly feetPosition: { readonly x: number; readonly z: number }; readonly yawRadians: number }
  readonly environmentalContact: { readonly simulationElapsedSecs: number }
}

const floor = Array.from({ length: 225 }, (_, index) => ({
  dimension: 'overworld' as const,
  at: { x: 1 + index % 15, y: 199, z: 1 + Math.floor(index / 15) },
  block: 'stone' as const,
}))

const open = async (page: Page, z = 8.5): Promise<void> => {
  await openScene(page, 'F01', {
    mode: 'creative', slots: [{ item: 'stone', count: 64 }],
    blocks: [...floor, ...[5, 6].map((z) => ({ dimension: 'overworld' as const, at: { x: 8, y: 201, z }, block: 'stone' as const }))],
    state: { player: { feetPosition: { x: 8.5, y: 200, z }, yawRadians: 0, pitchRadians: 0 } },
  })
  await waitForWorld(page)
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-player-grounded', 'true')
  await expect(page.getByTestId('touch-controls')).toBeVisible()
}

const centre = async (page: Page, selector: string): Promise<Point> => {
  const box = await page.locator(selector).boundingBox()
  if (box === null) throw new Error(`touch target has no box: ${selector}`)
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

const touch = (client: CDPSession, type: 'touchStart' | 'touchMove' | 'touchEnd', points: ReadonlyArray<Point>): Promise<unknown> =>
  client.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((point, id) => ({ ...point, id, radiusX: 4, radiusY: 4, force: 1 })) })

const snapshot = (page: Page): Promise<Snapshot> => observe<Snapshot>(page, 'gameplay.snapshot')
const distance = (a: Snapshot, b: Snapshot): number =>
  Math.hypot(a.pose.feetPosition.x - b.pose.feetPosition.x, a.pose.feetPosition.z - b.pose.feetPosition.z)

const after = async (page: Page, seconds: number): Promise<Snapshot> => {
  const start = (await snapshot(page)).environmentalContact.simulationElapsedSecs
  return waitForSimulationProgress(page, async () => ({
    frames: Number(await page.locator('body').getAttribute('data-frames')), value: await snapshot(page),
  }), (value) => value.environmentalContact.simulationElapsedSecs >= start + seconds, { description: `${String(seconds)} simulated seconds` })
}

test('Z-06 touch moves, looks and opens the inventory', { tag: ['@catalog:t1/Z-06'] }, async ({ page }) => {
  await open(page)
  const client = await page.context().newCDPSession(page)
  const forward = await centre(page, '[data-touch-action="moveForward"]')
  const before = await snapshot(page)
  await touch(client, 'touchStart', [forward])
  const moved = await after(page, 1)
  await touch(client, 'touchEnd', [])
  expect(distance(before, moved), 'touch moves the player').toBeGreaterThan(0.3)
  const look = await centre(page, '[data-testid="touch-look-surface"]')
  const facing = await snapshot(page)
  await touch(client, 'touchStart', [look])
  await touch(client, 'touchMove', [{ x: look.x + 70, y: look.y - 24 }])
  await touch(client, 'touchEnd', [])
  await expect.poll(async () => Math.abs((await snapshot(page)).pose.yawRadians - facing.pose.yawRadians)).toBeGreaterThan(0.01)
  await page.locator('[data-touch-action="openInventory"]').tap()
  await expect(page.locator('body')).toHaveAttribute('data-inventory-open', 'true')
})

test('Z-06 touch mines and places a block', { tag: ['@catalog:t1/Z-06'] }, async ({ page }) => {
  await open(page)
  const client = await page.context().newCDPSession(page)
  const canvas = page.locator('#game-canvas')
  const before = Number(await canvas.getAttribute('data-breaks-completed') ?? '0')
  await touch(client, 'touchStart', [await centre(page, '[data-touch-action="attack"]')])
  try {
    await expect.poll(async () => Number(await canvas.getAttribute('data-breaks-completed') ?? '0'), { timeout: 60_000 }).toBeGreaterThan(before)
  } finally {
    await touch(client, 'touchEnd', [])
  }
  expect((await readSave(page)).blockAt('overworld', { x: 8, y: 201, z: 6 })).toMatchObject({ block: 'air' })
  await page.locator('[data-touch-action="use"]').tap()
  expect((await readSave(page)).blockAt('overworld', { x: 8, y: 201, z: 6 })).toMatchObject({ block: 'stone' })
})

test('Z-06 touch sneaking slows movement', { tag: ['@catalog:t1/Z-06'] }, async ({ page }) => {
  await open(page, 13.5)
  const sneak = page.locator('[data-touch-action="sneak"]')
  await expect(sneak).toBeVisible()
  const client = await page.context().newCDPSession(page)
  const forward = await centre(page, '[data-touch-action="moveForward"]')
  const start = await snapshot(page)
  await touch(client, 'touchStart', [forward])
  const walked = await after(page, 1)
  await touch(client, 'touchEnd', [])
  const from = await snapshot(page)
  await touch(client, 'touchStart', [await centre(page, '[data-touch-action="sneak"]')])
  await touch(client, 'touchStart', [await centre(page, '[data-touch-action="sneak"]'), forward])
  const crouched = await after(page, 1)
  await touch(client, 'touchEnd', [])
  expect(distance(start, walked), 'walking moves the player').toBeGreaterThan(1)
  expect(distance(from, crouched), 'sneaking still moves the player').toBeGreaterThan(0.3)
  expect(distance(from, crouched), 'sneaking is slower than walking').toBeLessThan(distance(start, walked) * 0.5)
})

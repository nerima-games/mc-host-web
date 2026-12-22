import { expect, test, type Page } from '@playwright/test'
import { startGameSession } from './helpers/session'
import { clearDatabase } from './helpers/database'
import { callQa } from './helpers/qa'

const give = async (page: Page, item: string): Promise<void> => {
  await page.evaluate(async (value) => {
    const qa = window.__NERIMA_GAMES_QA__ as unknown as { dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ _tag: string }> }
    const result = await qa.dispatch('screens.debug', 'give', { item: value, count: 1 })
    if (result._tag !== 'Success') throw new Error(`Unable to give ${value}`)
  }, item)
}

const lockPointer = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('#game-canvas')
    if (canvas === null) throw new Error('Missing canvas')
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => canvas })
    document.dispatchEvent(new Event('pointerlockchange'))
  })
}

test('spyglass input restores FOV and HUD on release, blur and selection change', async ({ page }) => {
  await clearDatabase(page)
  await startGameSession(page, 'held-tool-spyglass')
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await give(page, 'spyglass')
  await give(page, 'stone')
  await lockPointer(page)
  await page.keyboard.press('KeyE')
  const inventory = page.locator('#inventory-root')
  await expect(inventory).toBeVisible()
  await inventory.locator('[data-region="hotbar"] [data-slot-index="1"]').dragTo(
    inventory.locator('[data-region="main"] [data-slot-index="18"]'),
  )
  await page.keyboard.press('KeyE')
  const snapshot = await callQa<{ inventory: { slots: Array<{ item: string } | null> } }>(page, 'gameplay.snapshot')
  expect(snapshot.inventory.slots[0]?.item).toBe('spyglass')
  expect(snapshot.inventory.slots[27]?.item).toBe('stone')
  await expect(page.locator('[data-mx-ui="hotbar"] [data-mx-ui="slot"]').nth(0)).toHaveAttribute('aria-label', /望遠鏡/)
  await lockPointer(page)
  const canvas = page.locator('#game-canvas')
  await canvas.hover()
  for (const release of ['mouse', 'blur', 'selection'] as const) {
    await test.step(release, async () => {
      await page.keyboard.press('Digit1')
      await page.mouse.down({ button: 'right' })
      await expect(page.locator('[data-screen="S32"]')).toHaveAttribute('data-screen-state', 'spyglass')
      await expect(canvas).toHaveAttribute('data-fov-scale', '0.1')
      await expect(page.locator('#hud-root')).toBeHidden()
      if (release === 'mouse') await page.mouse.up({ button: 'right' })
      if (release === 'blur') await page.evaluate(() => window.dispatchEvent(new Event('blur')))
      if (release === 'selection') await page.keyboard.press('Digit2')
      await expect(canvas).toHaveAttribute('data-fov-scale', '1')
      await expect(page.locator('#hud-root')).toBeVisible()
      await page.mouse.up({ button: 'right' })
      if (release === 'blur') await lockPointer(page)
    })
  }
})

test('opens a targeted chest without consuming the held empty map', async ({ page }) => {
  await clearDatabase(page)
  await startGameSession(page, 'held-map-chest')
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await callQa(page, 'gameplay.setPose', 105)
  await give(page, 'map')
  await lockPointer(page)
  const canvas = page.locator('#game-canvas')
  await canvas.hover()
  await canvas.click({ button: 'right' })
  await expect(page.locator('[data-mx-ui="chest-storage"]')).toBeVisible()
  const snapshot = await callQa<{ inventory: { slots: Array<{ item: string; count: number } | null> } }>(page, 'gameplay.snapshot')
  expect(snapshot.inventory.slots[0]).toMatchObject({ item: 'map', count: 1 })
})

test('creates a map through input and restores its identity after walking and saving', async ({ page }) => {
  await clearDatabase(page)
  await startGameSession(page, 'held-tool-map')
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await give(page, 'stone')
  await give(page, 'dirt')
  await give(page, 'cobblestone')
  await give(page, 'map')
  await lockPointer(page)
  await page.keyboard.press('Digit4')
  const canvas = page.locator('#game-canvas')
  await canvas.hover()
  await canvas.click({ button: 'right' })
  await expect(page.locator('[data-screen="S32"]')).toHaveAttribute('data-screen-state', 'map')
  await expect(page.locator('[data-mx-ui="hotbar"] [data-mx-ui="slot"]').nth(3)).toHaveAttribute('aria-label', /地図/)
  await expect(page.getByRole('img', { name: /地図/ })).toBeAttached()
  type Snapshot = { pose: { feetPosition: { x: number; z: number } }; inventory: { slots: Array<{ item: string; components?: { mapId?: number } } | null> } }
  const before = await callQa<Snapshot>(page, 'gameplay.snapshot')
  const id = before.inventory.slots[3]?.components?.mapId
  expect(id).toBeDefined()
  await page.keyboard.down('KeyW')
  await expect.poll(async () => {
    const current = await callQa<Snapshot>(page, 'gameplay.snapshot')
    return Math.hypot(current.pose.feetPosition.x - before.pose.feetPosition.x, current.pose.feetPosition.z - before.pose.feetPosition.z)
  }).toBeGreaterThan(0.1)
  await page.keyboard.up('KeyW')
  await callQa(page, 'persistence.flush')
  const exploredPixels = await page.evaluate(async (mapId) => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('tsumiki-lands')
      request.addEventListener('success', () => resolve(request.result), { once: true })
      request.addEventListener('error', () => reject(request.error), { once: true })
    })
    try {
      const record = await new Promise<unknown>((resolve, reject) => {
        const request = database.transaction('saves').objectStore('saves').get('mc-compose/session/held-tool-map/head')
        request.addEventListener('success', () => resolve(request.result), { once: true })
        request.addEventListener('error', () => reject(request.error), { once: true })
      }) as { envelope?: { payload?: { state?: { maps?: { maps: Array<{ id: number; pixels: string }> } } } } }
      const pixels = record.envelope?.payload?.state?.maps?.maps.find((map) => map.id === mapId)?.pixels
      if (pixels === undefined) throw new Error('Persisted map is missing')
      return Array.from(atob(pixels)).filter((pixel) => pixel.charCodeAt(0) !== 0).length
    } finally {
      database.close()
    }
  }, id)
  expect(exploredPixels).toBeGreaterThan(0)
  await page.reload()
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  const after = await callQa<Snapshot>(page, 'gameplay.snapshot')
  expect(after.inventory.slots[3]?.components?.mapId).toBe(id)
  await lockPointer(page)
  await page.keyboard.press('Digit4')
  await expect(page.locator('[data-screen="S32"]')).toHaveAttribute('data-screen-state', 'map')
})

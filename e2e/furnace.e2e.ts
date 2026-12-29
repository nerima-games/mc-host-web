import { expect, type Page } from '@playwright/test'
import { sealSaveEnvelope, type SaveEnvelope } from '@nerima-games/mc-save'
import { Result } from 'effect'
import { test } from './catalog/cases/measured'

import { callQa, callQaWithFrames } from './helpers/qa'
import { startGameSession } from './helpers/session'
import { waitForSimulationProgress } from './helpers/simulation-wait'

type Slot = { readonly item: string; readonly count: number } | null
type GameplaySnapshot = {
  readonly inventory: { readonly slots: ReadonlyArray<Slot> }
  readonly vitals: { readonly totalExperience: number }
}

const snapshot = (page: Page): Promise<GameplaySnapshot> => callQa(page, 'gameplay.snapshot')

const experience = async (page: Page): Promise<number> => (await snapshot(page)).vitals.totalExperience

const itemCount = async (page: Page, item: string): Promise<number> =>
  (await snapshot(page)).inventory.slots.reduce((count, slot) => count + (slot?.item === item ? slot.count : 0), 0)

const grantPointerLock = async (page: Page): Promise<void> => {
  await page.locator('#game-canvas').hover()
  await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('#game-canvas')
    if (canvas === null) throw new Error('missing game canvas')
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => canvas })
    document.dispatchEvent(new Event('pointerlockchange'))
  })
}

// While the faked lock still reads as held, the mouse travelling over an open screen turns the view.
const releasePointerLock = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => null })
    document.dispatchEvent(new Event('pointerlockchange'))
  })
}

const startRunningGame = async (page: Page, sessionId: string): Promise<void> => {
  await startGameSession(page, sessionId)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
}

// Gathering and crafting the materials is covered by player-experience, so the saved hotbar is
// rewritten while no game document is open, and the host then loads it as any other save.
const stockSavedHotbar = async (
  page: Page,
  sessionId: string,
  stacks: ReadonlyArray<{ readonly item: string; readonly count: number }>,
): Promise<void> => {
  await callQa(page, 'persistence.flush')
  const resetDocument = '/__e2e__/stock-hotbar'
  await page.route(`**${resetDocument}`, (route) => route.fulfill({
    status: 200,
    contentType: 'text/html',
    body: '<!doctype html><title>Stock hotbar</title>',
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
  const saved = payload as {
    readonly state: { readonly storage: { readonly inventory: { readonly slots: ReadonlyArray<object | null> } } }
  }
  const { storage } = saved.state
  const seeded = storage.inventory.slots[0]
  const slots = storage.inventory.slots.map((slot, index) => {
    const stack = stacks[index]
    return stack === undefined ? slot : { ...seeded, ...stack }
  })
  const envelope = Result.getOrThrow(sealSaveEnvelope({
    format,
    version,
    payload: {
      ...saved,
      state: { ...saved.state, storage: { ...storage, inventory: { ...storage.inventory, slots } } },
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

test('a furnace burns fuel and pays smelting experience once per removed output', { tag: ['@ledger:crafting/furnace'] }, async ({ page }) => {
  test.setTimeout(180_000)
  const sessionId = 'furnace-experience-e2e'
  await startRunningGame(page, sessionId)
  await callQa(page, 'gameplay.seedWoodenPickaxeProgression')
  // Raw gold smelts for exactly 1 experience, so no fractional roll is involved.
  await stockSavedHotbar(page, sessionId, [
    { item: 'furnace', count: 1 },
    { item: 'raw_gold', count: 3 },
    { item: 'coal', count: 1 },
  ])
  await startRunningGame(page, sessionId)

  const canvas = page.locator('#game-canvas')
  const inventory = page.locator('#inventory-root')
  const input = inventory.locator('[data-furnace-slot="input"]')
  const fuel = inventory.locator('[data-furnace-slot="fuel"]')
  const output = inventory.locator('[data-furnace-slot="output"]')
  const openFurnaceHolding = async (digit: number): Promise<void> => {
    await page.keyboard.press(`Digit${digit}`)
    await expect(page.locator(`#hud-root [data-mx-ui="hotbar"] [data-slot-index="${digit - 1}"]`))
      .toHaveAttribute('data-selected', /.*/)
    await grantPointerLock(page)
    await canvas.click({ button: 'right' })
    await expect(inventory).toHaveAttribute('aria-label', 'Furnace')
    await expect(inventory).toBeVisible()
    await releasePointerLock(page)
  }
  const close = async (): Promise<void> => {
    await page.keyboard.press('KeyE')
    await expect(inventory).toBeHidden()
  }
  const waitForOutput = (count: number): Promise<unknown> => waitForSimulationProgress(
    page,
    () => output.evaluate((element) => ({
      frames: Number(document.body.getAttribute('data-frames')),
      value: element.getAttribute('aria-label'),
    })),
    (label) => label !== null && label.endsWith(`: 金インゴット、${count} 個`),
    { description: `furnace output reaches ${count} gold ingots` },
  )

  await grantPointerLock(page)
  await canvas.click({ button: 'right' })
  await expect.poll(() => itemCount(page, 'furnace')).toBe(0)
  const before = await experience(page)

  await openFurnaceHolding(2)
  await input.click()
  await input.click()
  await expect(input).toHaveAttribute('aria-label', /: 未精製の金、2 個$/)
  await close()
  await openFurnaceHolding(3)
  await fuel.click()
  await expect.poll(() => itemCount(page, 'coal')).toBe(0)
  await waitForOutput(2)
  expect(await experience(page), 'smelting alone pays nothing').toBe(before)

  await output.click({ modifiers: ['Shift'] })
  await expect.poll(() => itemCount(page, 'gold_ingot')).toBe(2)
  await expect.poll(() => experience(page)).toBe(before + 2)
  await expect(page.locator('[data-mx-ui="experience-fill"]')).not.toHaveCSS('width', '0px')
  await output.press('Enter')
  expect(await experience(page), 'an empty output pays nothing').toBe(before + 2)
  await close()

  await openFurnaceHolding(2)
  await input.click()
  // The coal is still burning, so this smelt needs no second fuel.
  await waitForOutput(1)
  await close()

  // Breaking the furnace pays for the output still inside it, and picking that output up does not
  // pay again.
  await page.keyboard.press('Digit9')
  await grantPointerLock(page)
  await page.mouse.down({ button: 'left' })
  try {
    await waitForSimulationProgress(
      page,
      () => callQaWithFrames<GameplaySnapshot>(page, 'gameplay.snapshot'),
      (current) => current.vitals.totalExperience > before + 2,
      { description: 'breaking the furnace pays the remaining experience' },
    )
  } finally {
    await page.mouse.up({ button: 'left' })
  }
  // The drop rests on the block that supported the furnace, one step up and out of pickup reach.
  await page.keyboard.down('KeyW')
  await page.keyboard.down('Space')
  try {
    await waitForSimulationProgress(
      page,
      () => callQaWithFrames<GameplaySnapshot>(page, 'gameplay.snapshot'),
      (current) => current.inventory.slots.some((slot) => slot?.item === 'gold_ingot' && slot.count === 3),
      { description: 'jumping up to the dropped gold ingot picks it up' },
    )
  } finally {
    await page.keyboard.up('Space')
    await page.keyboard.up('KeyW')
  }
  expect(await experience(page)).toBe(before + 3)
})

import { getDisplayName, itemComponents, type ItemComponents, type ItemType } from '@nerima-games/mc-kernel'
import { expect, type Locator, type Page } from '@playwright/test'
import { catalogTags, test } from './catalog/cases/measured'
import { Result } from 'effect'

import { callQa } from './helpers/qa'
import { startGameSession } from './helpers/session'
import { waitForSimulationProgress } from './helpers/simulation-wait'

const CATALOG_TAGS = catalogTags('player-experience')

type GameplaySnapshot = {
  readonly inventory: {
    readonly slots: ReadonlyArray<{
      readonly item: string
      readonly count: number
      readonly components: ItemComponents
    } | null>
    readonly durability: ReadonlyArray<{ readonly current: number; readonly max: number } | null>
  }
  readonly ignitionTarget: {
    readonly block: number | null
  }
}

const selectedSlotIndex = async (hotbar: Locator): Promise<number> =>
  hotbar.locator('[data-mx-ui="slot"]').evaluateAll((slots) =>
    slots.findIndex((slot) => slot.hasAttribute('data-selected')),
  )

const grantPointerLock = async (page: Page): Promise<void> => {
  await page.evaluate(() => {
    const gameCanvas = document.querySelector<HTMLCanvasElement>('#game-canvas')
    if (gameCanvas === null) throw new Error('missing game canvas')
    Object.defineProperty(document, 'pointerLockElement', {
      configurable: true,
      get: () => gameCanvas,
    })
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

test.describe('player inventory experience', () => {
  test('keeps HUD selection and the interactive inventory overlay in sync', { tag: CATALOG_TAGS }, async ({ page }) => {
    await startGameSession(page)
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

    const hud = page.locator('#hud-root')
    const inventory = page.locator('#inventory-root')
    const hudHotbar = hud.locator('[data-mx-ui="hotbar"]')
    const inventoryHotbar = inventory.locator('[data-region="hotbar"]')
    await expect(inventory).toBeHidden()
    await expect(inventory).not.toHaveAttribute('aria-readonly', 'true')
    await expect(inventory).not.toHaveAttribute('data-readonly', 'true')
    await expect(inventory.locator('[data-region="hotbar"] [data-mx-ui="slot"]')).toHaveCount(9)
    await expect(inventory.locator('[data-region="main"] [data-mx-ui="slot"]')).toHaveCount(27)

    await page.keyboard.press('Digit3')
    await expect.poll(() => selectedSlotIndex(hudHotbar)).toBe(2)

    await page.keyboard.press('KeyE')
    await expect(inventory).toBeVisible()
    await expect(inventory).toHaveAttribute('aria-label', 'Inventory')
    await expect(
      inventory.locator('[data-region="crafting-grid"] [data-mx-ui="slot"]'),
    ).toHaveCount(4)
    await expect(page.locator('body')).toHaveAttribute('data-inventory-open', 'true')
    await expect.poll(() => selectedSlotIndex(inventoryHotbar)).toBe(2)

    await page.keyboard.press('Digit5')
    await expect.poll(() => selectedSlotIndex(hudHotbar)).toBe(2)
    await expect.poll(() => selectedSlotIndex(inventoryHotbar)).toBe(2)

    await page.keyboard.press('KeyE')
    await expect(inventory).toBeHidden()
    await page.keyboard.press('Digit5')
    await expect.poll(() => selectedSlotIndex(hudHotbar)).toBe(4)
  })

  test('lists what the held items can and cannot craft', { tag: CATALOG_TAGS }, async ({ page }) => {
    await startGameSession(page)
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
    await callQa(page, 'gameplay.seedCraftingLog')
    await page.keyboard.press('KeyE')

    const screen = page.locator('[data-screen="S08"]')
    await expect(screen.locator('[data-region="crafting-grid"] [data-mx-ui="slot"]')).toHaveCount(4)
    const entries = (state: 'craftable' | 'uncraftable', output: RegExp): Locator =>
      screen.locator(`[data-mx-ui="recipe-book-${state}"] [data-mx-ui="recipe-book-entry"]:visible`)
        .filter({ has: page.locator('[data-mx-ui="recipe-book-output"]', { hasText: output }) })
    await expect(entries('craftable', /^オークの板材 ×/)).not.toHaveCount(0)
    await expect(entries('uncraftable', /^オークの板材 ×/)).toHaveCount(0)
    const pickaxe = entries('uncraftable', /^ダイヤモンドのつるはし ×/)
    await expect(pickaxe).toHaveCount(1)
    await expect(pickaxe).toHaveCSS('border-top-style', 'dashed')
    await expect(entries('craftable', /^ダイヤモンドのつるはし ×/)).toHaveCount(0)
  })

  test('crafts four planks through the service and clears a draft on close', { tag: CATALOG_TAGS.concat('@ledger:crafting/grid-2x2') }, async ({ page }) => {
    await startGameSession(page)
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
    await callQa(page, 'gameplay.seedCraftingLog')

    const inventory = page.locator('#inventory-root')
    const hotbarSlot = inventory.locator('[data-region="hotbar"] [data-slot-index="0"]')
    const craftingCell = inventory.locator('[data-region="crafting-grid"] [data-slot-index="0"]')
    const output = inventory.locator('[data-mx-ui="crafting-output"]')

    await page.keyboard.press('KeyE')
    await expect(inventory).toBeVisible()
    await expect(hotbarSlot).toHaveAttribute('aria-label', /: オークの原木、/)

    await hotbarSlot.click()
    await craftingCell.focus()
    await page.keyboard.press('Enter')
    await expect(output).toHaveAttribute('aria-label', /: オークの板材、4 個$/)

    await output.click()
    await expect(inventory.locator('[data-mx-ui="inventory-status"]')).toContainText(
      'Crafted 4 オークの板材',
    )
    await expect(hotbarSlot).toHaveAttribute('aria-label', /: オークの板材、4 個$/)
    await expect(page.locator('body')).toHaveAttribute('data-session-persistence', /dirty|saved/)

    const mainSlot = inventory.locator('[data-region="main"] [data-slot-index="0"]')
    await hotbarSlot.click({ button: 'right' })
    await expect(hotbarSlot).toHaveAttribute('aria-label', /: オークの板材、2 個$/)
    await mainSlot.click({ button: 'right' })
    await expect(mainSlot).toHaveAttribute('aria-label', /: オークの板材、1 個$/)
    await mainSlot.click({ button: 'right' })
    await expect(mainSlot).toHaveAttribute('aria-label', /: オークの板材、2 個$/)

    await mainSlot.click()
    await expect(mainSlot).toHaveAttribute('aria-label', /空き/)
    await hotbarSlot.click()
    await expect(hotbarSlot).toHaveAttribute('aria-label', /: オークの板材、4 個$/)

    await callQa(page, 'gameplay.seedCraftingLog')
    await hotbarSlot.click()
    await craftingCell.focus()
    await page.keyboard.press('Enter')
    await expect(craftingCell).toHaveAttribute('aria-label', /: オークの原木、/)

    await page.keyboard.press('KeyE')
    await expect(inventory).toBeHidden()
    await page.keyboard.press('KeyE')
    await expect(inventory).toBeVisible()
    await expect(craftingCell).toHaveAttribute('aria-label', /空き/)
    await expect(
      inventory.locator('[data-mx-ui="crafting-outcome"]'),
    ).toHaveAttribute('data-crafting-state', 'unknown')
    await expect(output).toBeHidden()
  })

    test('moves a complete stack between ordinary inventory slots by dragging', { tag: CATALOG_TAGS }, async ({ page }) => {
      await startGameSession(page)
      await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
    await callQa(page, 'gameplay.seedCreativeBreakEncounter')

    const inventory = page.locator('#inventory-root')
    const source = inventory.locator('[data-region="hotbar"] [data-slot-index="0"]')
    const destination = inventory.locator('[data-region="main"] [data-slot-index="0"]')

    await page.keyboard.press('KeyE')
    await expect(inventory).toBeVisible()
    await expect(source).toHaveAttribute('aria-label', /: 石、2 個$/)
    await expect(destination).toHaveAttribute('aria-label', /空き/)

    await source.dragTo(destination)

    await expect(source).toHaveAttribute('aria-label', /空き/)
    await expect(destination).toHaveAttribute('aria-label', /: 石、2 個$/)
    const snapshot = await callQa<GameplaySnapshot>(page, 'gameplay.snapshot')
    expect(snapshot.inventory.slots[0]).toBeNull()
    expect(snapshot.inventory.slots[9]).toEqual({
      item: 'stone',
      count: 2,
      components: Result.getOrThrow(itemComponents('stone')),
    })
    })

    test('a stack grabbed by its icon moves to the slot it is dropped on', { tag: CATALOG_TAGS }, async ({ page }) => {
      await startGameSession(page)
      await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
      await callQa(page, 'gameplay.seedCreativeBreakEncounter')

      const inventory = page.locator('#inventory-root')
      const source = inventory.locator('[data-region="hotbar"] [data-slot-index="0"]')
      const destination = inventory.locator('[data-region="main"] [data-slot-index="13"]')
      await page.keyboard.press('KeyE')
      await expect(source).toHaveAttribute('aria-label', /: 石、2 個$/)
      await expect(destination).toHaveAttribute('aria-label', /空き/)

      const pressed = await source.evaluate((slot) => {
        const box = slot.getBoundingClientRect()
        return document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2)?.tagName
      })
      expect(pressed, 'the middle of the slot is its icon').toBe('IMG')
      const drag = await page.evaluateHandle(() => {
        const seen: { source?: string | null } = {}
        document.addEventListener('dragstart', ({ target }) => {
          seen.source = target instanceof Element ? target.getAttribute('data-mx-ui') ?? target.tagName : null
        }, { capture: true, once: true })
        return seen
      })
      await source.dragTo(destination)

      await expect.soft(destination, 'the stack lands where it is dropped').toHaveAttribute('aria-label', /: 石、2 個$/)
      await expect.soft(source).toHaveAttribute('aria-label', /空き/)
      expect(await drag.evaluate(({ source: element }) => element), 'the slot is dragged, not the picture in it').toBe('slot')
    })

    test('places an inventory stack into the crafting grid by dragging', { tag: CATALOG_TAGS }, async ({ page }) => {
      await startGameSession(page)
      await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
      await callQa(page, 'gameplay.seedCraftingLog')

      const inventory = page.locator('#inventory-root')
      const source = inventory.locator('[data-region="hotbar"] [data-slot-index="0"]')
      const craftingCell = inventory.locator('[data-region="crafting-grid"] [data-slot-index="0"]')
      const output = inventory.locator('[data-mx-ui="crafting-output"]')

      await page.keyboard.press('KeyE')
      await expect(inventory).toBeVisible()
      await expect(source).toHaveAttribute('aria-label', /: オークの原木、1 個$/)
      await expect(craftingCell).toHaveAttribute('aria-label', /空き/)

      await page.locator('body').evaluate((body) => body.removeAttribute('data-equipment-action'))
      await source.dragTo(craftingCell)

      await expect(page.locator('body')).toHaveAttribute('data-equipment-action', 'accepted')
      await expect(source).toHaveAttribute('aria-label', /: オークの原木、1 個$/)
      await expect(craftingCell).toHaveAttribute('aria-label', /: オークの原木、1 個$/)
      await expect(output).toHaveAttribute('aria-label', /: オークの板材、4 個$/)
    })

    test('progresses from wood through diamond and mines obsidian', { tag: CATALOG_TAGS.concat('@ledger:survival/mining', '@ledger:crafting/grid-3x3') }, async ({ page }) => {
    // Wood/crafting/mining plus a 3-ingot smelt, end to end. The smelt waits
    // below are simulation-gated (see waitForSimulationProgress) rather than
    // wall-clock-bound, so this outer budget only needs to be a coarse
    // backstop against a genuine hang.
    const TEST_TIMEOUT_MS = 300_000
    test.setTimeout(TEST_TIMEOUT_MS)
    const testStartedAt = Date.now()
    // waitForSimulationProgress derives its default backstop from this test's
    // TOTAL timeout rather than the time left, so a wait that starts late in
    // the test can only fail after Playwright's outer timeout has fired.
    // Bounding the furnace waits by the remaining budget keeps their own
    // diagnostics ahead of the outer timeout.
    const TEST_TIMEOUT_MARGIN_MS = 15_000
    const MIN_WAIT_BACKSTOP_MS = 5_000
    const remainingFurnaceWaitMs = (): number =>
      Math.max(
        MIN_WAIT_BACKSTOP_MS,
        TEST_TIMEOUT_MS - (Date.now() - testStartedAt) - TEST_TIMEOUT_MARGIN_MS,
      )
    await startGameSession(page)
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
    await callQa(page, 'gameplay.seedWoodenPickaxeProgression')

    const canvas = page.locator('#game-canvas')
    const inventory = page.locator('#inventory-root')
    const craftingCells = inventory.locator(
      '[data-region="crafting-grid"] [data-mx-ui="slot"]',
    )
    const output = inventory.locator('[data-mx-ui="crafting-output"]')
    const inventoryItemSlot = (item: ItemType): Locator => {
      const displayName = Result.getOrThrow(getDisplayName({ kind: 'item', id: item, language: 'ja' }))
      return inventory.locator(
        `[data-region="hotbar"] [data-mx-ui="slot"][aria-label*=": ${displayName}、"], ` +
        `[data-region="main"] [data-mx-ui="slot"][aria-label*=": ${displayName}、"]`,
      ).first()
    }

    const hotbar = page.locator('#hud-root [data-mx-ui="hotbar"]')
    let expectedSlotIndex = -1
    const prepareWorldInput = async (): Promise<void> => {
      if (await inventory.isVisible()) await page.keyboard.press('KeyE')
      await expect(inventory).toBeHidden()
      await expect(page.locator('body')).not.toHaveAttribute('data-inventory-open', 'true')
    }
    const clickWorld = async (): Promise<void> => {
      await prepareWorldInput()
      await expect.poll(() => selectedSlotIndex(hotbar)).toBe(expectedSlotIndex)
      await grantPointerLock(page)
      await canvas.click({ button: 'right' })
    }
    const placeBlock = async (): Promise<void> => {
      const before = Number(await canvas.getAttribute('data-placements-requested') ?? '0')
      await clickWorld()
      const uiAfterClick = { visible: await inventory.isVisible(), label: await inventory.getAttribute('aria-label') }
      await expect.poll(async () => ({
        placements: Number(await canvas.getAttribute('data-placements-requested') ?? '0'),
        uiVisible: await inventory.isVisible(),
        uiLabel: await inventory.getAttribute('aria-label'),
      }), { message: `Placement click UI immediately after click: ${JSON.stringify(uiAfterClick)}` })
        .toMatchObject({ placements: before + 1 })
    }

    await page.keyboard.press('KeyE')
    await expect(inventory).toBeVisible()
    await expect(inventoryItemSlot('oak_log')).toHaveAttribute('aria-label', /: オークの原木、3 個$/)

    for (let craftIndex = 0; craftIndex < 3; craftIndex += 1) {
      await inventoryItemSlot('oak_log').click()
      await craftingCells.nth(0).click()
      await expect(output).toHaveAttribute('aria-label', /: オークの板材、4 個$/)
      await output.click()
    }
    await expect(inventoryItemSlot('oak_planks')).toHaveAttribute('aria-label', /: オークの板材、12 個$/)

    for (const cellIndex of [0, 1, 2, 3]) {
      await inventoryItemSlot('oak_planks').click()
      await craftingCells.nth(cellIndex).click()
    }
    await expect(output).toHaveAttribute('aria-label', /: 工作台、1 個$/)
    await output.click()

    const craftingTableSlot = inventory.locator(
      '[data-region="hotbar"] [data-mx-ui="slot"][aria-label*=": 工作台、"]',
    )
    await expect(craftingTableSlot).toHaveAttribute('aria-label', /: 工作台、1 個$/)
    const craftingTableSlotIndex = Number(
      await craftingTableSlot.getAttribute('data-slot-index'),
    )

    await page.keyboard.press('KeyE')
    await expect(inventory).toBeHidden()
    await prepareWorldInput()
    await page.keyboard.press(`Digit${craftingTableSlotIndex + 1}`)
    await expect.poll(() => selectedSlotIndex(hotbar)).toBe(craftingTableSlotIndex)
    expectedSlotIndex = craftingTableSlotIndex
    const heldTableSlot = page.locator(
      `#hud-root [data-mx-ui="hotbar"] [data-slot-index="${craftingTableSlotIndex}"]`,
    )
    await expect(heldTableSlot).toContainText('工作台')

    await canvas.hover()
    await placeBlock()
    await expect(heldTableSlot).toHaveAttribute('data-empty', '')

    await clickWorld()
    await expect(inventory).toBeVisible()
    await expect(inventory).toHaveAttribute('aria-label', 'Crafting Table')
    await expect(craftingCells).toHaveCount(9)

    for (const cellIndex of [0, 3]) {
      await inventoryItemSlot('oak_planks').click()
      await craftingCells.nth(cellIndex).click()
    }
    await expect(output).toHaveAttribute('aria-label', /: 棒、4 個$/)
    await output.click()

    for (const cellIndex of [0, 1, 2]) {
      await inventoryItemSlot('oak_planks').click()
      await craftingCells.nth(cellIndex).click()
    }
    for (const cellIndex of [4, 7]) {
      await inventoryItemSlot('stick').click()
      await craftingCells.nth(cellIndex).click()
    }
    await expect(output).toHaveAttribute('aria-label', /: 木のつるはし、1 個$/)
    await output.click()
    await expect(inventoryItemSlot('wooden_pickaxe')).toHaveAttribute(
      'aria-label',
      /: 木のつるはし、1 個$/,
    )

    const selectHotbarItem = async (item: ItemType): Promise<number> => {
      const displayName = Result.getOrThrow(getDisplayName({ kind: 'item', id: item, language: 'ja' }))
      const slot = inventory.locator(
        `[data-region="hotbar"] [data-mx-ui="slot"][aria-label*=": ${displayName}、"]`,
      )
      await expect(slot).toHaveCount(1)
      const slotIndex = Number(await slot.getAttribute('data-slot-index'))
      await prepareWorldInput()
      await page.keyboard.press(`Digit${slotIndex + 1}`)
      await expect.poll(() => selectedSlotIndex(hotbar)).toBe(slotIndex)
      expectedSlotIndex = slotIndex
      return slotIndex
    }
    const itemCount = async (item: string): Promise<number> => {
      const snapshot = await callQa<GameplaySnapshot>(page, 'gameplay.snapshot')
      return snapshot.inventory.slots.reduce(
        (count, slot) => count + (slot?.item === item ? slot.count : 0),
        0,
      )
    }
    const mineCurrentTarget = async (): Promise<void> => {
      await prepareWorldInput()
      await expect.poll(() => selectedSlotIndex(hotbar)).toBe(expectedSlotIndex)
      const before = Number(await canvas.getAttribute('data-breaks-requested') ?? '0')
      await canvas.hover()
      await grantPointerLock(page)
      await page.mouse.down({ button: 'left' })
      try {
        // Mining accumulates progress over simulated frames — see
        // waitForSimulationProgress.
        await waitForSimulationProgress(
          page,
          () => page.evaluate((expected) => ({
            frames: Number(document.body.getAttribute('data-frames')),
            value: document.querySelector('#game-canvas')?.getAttribute('data-breaks-requested') === expected,
          }), String(before + 1)),
          (matched) => matched,
          { description: 'mining break progress' },
        )
      } finally {
        await page.mouse.up({ button: 'left' })
      }
    }

    await page.keyboard.press('KeyE')
    await expect(inventory).toBeHidden()
    const woodenPickaxeSlotIndex = await selectHotbarItem('wooden_pickaxe')

    for (let mined = 1; mined <= 3; mined += 1) {
      await callQa<unknown>(page, 'gameplay.setPose', 2)
      await mineCurrentTarget()
      await expect.poll(() => itemCount('cobblestone')).toBe(mined)
    }
    const afterStone = await callQa<GameplaySnapshot>(page, 'gameplay.snapshot')
    expect(afterStone.inventory.durability[woodenPickaxeSlotIndex]?.current).toBe(56)

    await callQa<unknown>(page, 'gameplay.returnToCraftingTable')
    await clickWorld()
    await expect(inventory).toBeVisible()
    await expect(inventory).toHaveAttribute('aria-label', 'Crafting Table')

    for (const cellIndex of [0, 1, 2]) {
      await inventoryItemSlot('cobblestone').click()
      await craftingCells.nth(cellIndex).click()
    }
    for (const cellIndex of [4, 7]) {
      await inventoryItemSlot('stick').click()
      await craftingCells.nth(cellIndex).click()
    }
    await expect(output).toHaveAttribute('aria-label', /: 石のつるはし、1 個$/)
    await output.click()
    await expect(inventoryItemSlot('stone_pickaxe')).toHaveAttribute(
      'aria-label',
      /: 石のつるはし、1 個$/,
    )

    await page.keyboard.press('KeyE')
    await expect(inventory).toBeHidden()
    const stonePickaxeSlotIndex = await selectHotbarItem('stone_pickaxe')
    for (let mined = 1; mined <= 3; mined += 1) {
      await callQa<unknown>(page, 'gameplay.setPose', 51)
      await mineCurrentTarget()
      await expect.poll(() => itemCount('raw_iron')).toBe(mined)
    }

    await callQa<unknown>(page, 'gameplay.setPose', 50)
    await mineCurrentTarget()
    await expect.poll(() => itemCount('coal')).toBe(1)

    const afterIron = await callQa<GameplaySnapshot>(page, 'gameplay.snapshot')
    expect(afterIron.inventory.durability[stonePickaxeSlotIndex]?.current).toBe(127)

    for (let mined = 1; mined <= 8; mined += 1) {
      await callQa<unknown>(page, 'gameplay.setPose', 2)
      await mineCurrentTarget()
      await expect.poll(() => itemCount('cobblestone')).toBe(mined)
    }
    const afterFurnaceStone = await callQa<GameplaySnapshot>(page, 'gameplay.snapshot')
    expect(afterFurnaceStone.inventory.durability[stonePickaxeSlotIndex]?.current).toBe(119)

    await callQa<unknown>(page, 'gameplay.returnToCraftingTable')
    await clickWorld()
    await expect(inventory).toBeVisible()
    await expect(inventory).toHaveAttribute('aria-label', 'Crafting Table')

    for (const cellIndex of [0, 1, 2, 3, 5, 6, 7, 8]) {
      await inventoryItemSlot('cobblestone').click()
      await craftingCells.nth(cellIndex).click()
    }
    await expect(output).toHaveAttribute('aria-label', /: かまど、1 個$/)
    await output.click()
    await expect(inventoryItemSlot('furnace')).toHaveAttribute('aria-label', /: かまど、1 個$/)

    await page.keyboard.press('KeyE')
    await expect(inventory).toBeHidden()
    await selectHotbarItem('raw_iron')
    await mineCurrentTarget()
    await expect.poll(() => itemCount('crafting_table')).toBe(1)
    await expect.poll(async () => {
      const snapshot = await callQa<GameplaySnapshot>(page, 'gameplay.snapshot')
      return snapshot.ignitionTarget.block
    }).toBe(0)
    await callQa<unknown>(page, 'gameplay.returnToCraftingTable')
    await selectHotbarItem('furnace')
    await placeBlock()
    await expect.poll(() => itemCount('furnace')).toBe(0)
    await selectHotbarItem('raw_iron')
    await clickWorld()
    await expect(inventory).toBeVisible()
    await expect(inventory).toHaveAttribute('aria-label', 'Furnace')

    const furnaceInput = inventory.locator('[data-furnace-slot="input"]')
    const furnaceFuel = inventory.locator('[data-furnace-slot="fuel"]')
    const furnaceOutput = inventory.locator('[data-furnace-slot="output"]')
    const cookProgress = inventory.locator('[data-mx-ui="furnace-cook-progress"]')
    await expect(furnaceInput).toBeFocused()
    await releasePointerLock(page)
    for (let inputCount = 1; inputCount <= 3; inputCount += 1) {
      await furnaceInput.click()
      await expect(furnaceInput).toHaveAttribute(
        'aria-label',
        new RegExp(`: 未精製の鉄、${inputCount} 個$`),
      )
    }

    await page.keyboard.press('KeyE')
    await expect(inventory).toBeHidden()
    await selectHotbarItem('coal')
    await canvas.hover()
    await clickWorld()
    await expect(inventory).toBeVisible()
    await releasePointerLock(page)
    const readFurnaceSlot = (
      slot: Locator,
    ): Promise<{ frames: number; value: string | null }> =>
      slot.evaluate((element) => ({
        frames: Number(document.body.getAttribute('data-frames')),
        value: element.getAttribute('aria-label'),
      }))

    // Coal ignites and is consumed in the same frame as the click, so the
    // fuel slot never paints `石炭、1 個`. Cook progress is the first stable
    // observable that the fuel was accepted.
    await furnaceFuel.click()
    // Cook progress only leaves 0 once the simulation has ticked the
    // furnace forward at least once. A bare `expect(...).not.toHaveAttribute`
    // here falls back to Playwright's default 5s real-time budget, which is
    // exactly the wall-clock assumption waitForSimulationProgress exists to
    // avoid. Each wait below is bounded by the remaining test budget so it
    // reports its own error before the 300s test timeout.
    await waitForSimulationProgress(
      page,
      () => cookProgress.evaluate((element) => ({
        frames: Number(document.body.getAttribute('data-frames')),
        value: element.getAttribute('aria-valuenow'),
      })),
      (value) => value !== null && value !== '0',
      { description: 'furnace cook progress leaves zero', backstopMs: remainingFurnaceWaitMs() },
    )
    await waitForSimulationProgress(
      page,
      () => readFurnaceSlot(furnaceOutput),
      (label) => label !== null && /: 鉄インゴット、3 個$/.test(label),
      {
        description: 'furnace smelting progress (3 iron ingots)',
        backstopMs: remainingFurnaceWaitMs(),
      },
    )

    await furnaceOutput.click()
    await expect.poll(() => itemCount('iron_ingot')).toBe(3)

    await page.keyboard.press('KeyE')
    await expect(inventory).toBeHidden()
    await selectHotbarItem('stone_pickaxe')
    await mineCurrentTarget()
    await expect.poll(() => itemCount('furnace')).toBe(1)

    await callQa<unknown>(page, 'gameplay.returnToCraftingTable')
    await selectHotbarItem('crafting_table')
    await placeBlock()
    await expect.poll(() => itemCount('crafting_table')).toBe(0)
    await clickWorld()
    await expect(inventory).toBeVisible()
    await expect(inventory).toHaveAttribute('aria-label', 'Crafting Table')

    for (const cellIndex of [0, 3]) {
      await inventoryItemSlot('oak_planks').click()
      await craftingCells.nth(cellIndex).click()
    }
    await expect(output).toHaveAttribute('aria-label', /: 棒、4 個$/)
    await output.click()

    for (const cellIndex of [0, 1, 2]) {
      await inventoryItemSlot('iron_ingot').click()
      await craftingCells.nth(cellIndex).click()
    }
    for (const cellIndex of [4, 7]) {
      await inventoryItemSlot('stick').click()
      await craftingCells.nth(cellIndex).click()
    }
    await expect(output).toHaveAttribute('aria-label', /: 鉄のつるはし、1 個$/)
    await output.click()
    await expect(inventoryItemSlot('iron_pickaxe')).toHaveAttribute(
      'aria-label',
      /: 鉄のつるはし、1 個$/,
    )

    await page.keyboard.press('KeyE')
    await expect(inventory).toBeHidden()
    const ironPickaxeSlotIndex = await selectHotbarItem('iron_pickaxe')
    const beforeGold = await callQa<GameplaySnapshot>(page, 'gameplay.snapshot')
    expect(beforeGold.inventory.durability[ironPickaxeSlotIndex]?.current).toBe(250)

    await callQa<unknown>(page, 'gameplay.setPose', 52)
    await mineCurrentTarget()
    await expect.poll(() => itemCount('raw_gold')).toBe(1)
    const afterGold = await callQa<GameplaySnapshot>(page, 'gameplay.snapshot')
    expect(afterGold.inventory.durability[ironPickaxeSlotIndex]?.current).toBe(249)

    for (let mined = 1; mined <= 3; mined += 1) {
      await callQa<unknown>(page, 'gameplay.setPose', 53)
      await mineCurrentTarget()
      await expect.poll(() => itemCount('diamond')).toBe(mined)
    }
    const afterDiamond = await callQa<GameplaySnapshot>(page, 'gameplay.snapshot')
    expect(afterDiamond.inventory.durability[ironPickaxeSlotIndex]?.current).toBe(246)

    await callQa<unknown>(page, 'gameplay.returnToCraftingTable')
    await clickWorld()
    await expect(inventory).toBeVisible()
    await expect(inventory).toHaveAttribute('aria-label', 'Crafting Table')

    for (const cellIndex of [0, 1, 2]) {
      await inventoryItemSlot('diamond').click()
      await craftingCells.nth(cellIndex).click()
    }
    for (const cellIndex of [4, 7]) {
      await inventoryItemSlot('stick').click()
      await craftingCells.nth(cellIndex).click()
    }
    await expect(output).toHaveAttribute('aria-label', /: ダイヤモンドのつるはし、1 個$/)
    await output.click()
    await expect(inventoryItemSlot('diamond_pickaxe')).toHaveAttribute(
      'aria-label',
      /: ダイヤモンドのつるはし、1 個$/,
    )

    await page.keyboard.press('KeyE')
    await expect(inventory).toBeHidden()
    const diamondPickaxeSlotIndex = await selectHotbarItem('diamond_pickaxe')
    const beforeObsidian = await callQa<GameplaySnapshot>(page, 'gameplay.snapshot')
    expect(beforeObsidian.inventory.durability[diamondPickaxeSlotIndex]?.current).toBe(1561)

    await callQa<unknown>(page, 'gameplay.setPose', 40)
    await mineCurrentTarget()
    await expect.poll(() => itemCount('obsidian')).toBe(1)
    const afterObsidian = await callQa<GameplaySnapshot>(page, 'gameplay.snapshot')
    expect(afterObsidian.inventory.durability[diamondPickaxeSlotIndex]?.current).toBe(1560)
      })

  test('opens an empty 3x3 crafting table through targeted canvas use', { tag: CATALOG_TAGS.concat('@ledger:crafting/grid-3x3') }, async ({ page }) => {
    await startGameSession(page)
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
    await callQa(page, 'gameplay.seedCraftingTableEncounter')

    const canvas = page.locator('#game-canvas')
    const hudHotbarSlot = page.locator(
      '#hud-root [data-mx-ui="hotbar"] [data-slot-index="0"]',
    )
    const inventory = page.locator('#inventory-root')
    const craftingCells = inventory.locator(
      '[data-region="crafting-grid"] [data-mx-ui="slot"]',
    )

    await expect(hudHotbarSlot).toHaveAttribute('data-empty', '')
    // hover() before grantPointerLock(): the render package's input adapter
    // accumulates movementX/movementY once it sees the faked
    // pointerlockchange, and Playwright cannot grant genuine pointer lock, so
    // a real cursor move after the fake lock (click()'s own move-to-target
    // step included) reads as a full-size look delta rather than a
    // per-frame one. Moving the cursor first makes click()'s internal move a
    // no-op.
    await canvas.hover()
    await grantPointerLock(page)
    await canvas.click({ button: 'right' })
    await expect(inventory).toBeVisible()
    await expect(inventory).toHaveAttribute('aria-label', 'Crafting Table')
    await expect(craftingCells).toHaveCount(9)
    await expect(
      inventory.locator('[data-region="crafting-grid"] [data-mx-ui="slot"][data-empty]'),
    ).toHaveCount(9)
  })
})

import type { Page } from '@playwright/test'
import type { AutopilotIntent, AutopilotOutcome } from '@nerima-games/mx-gameplay'

import { ensurePointerLock, lookAtPoint, type Point } from '../navigate'
import { autopilotObservation, countOf } from './observation'

type CraftIntent = Extract<AutopilotIntent, { _tag: 'Craft' }>
type SmeltIntent = Extract<AutopilotIntent, { _tag: 'Smelt' }>
type SelectIntent = Extract<AutopilotIntent, { _tag: 'Select' }>

const HOTBAR_SIZE = 9

const root = (page: Page) => page.locator('#inventory-root')

const slot = (page: Page, index: number) => index < HOTBAR_SIZE
  ? root(page).locator(`[data-region="hotbar"] [data-slot-index="${String(index)}"]`)
  : root(page).locator(`[data-region="main"] [data-slot-index="${String(index - HOTBAR_SIZE)}"]`)

export const centreOf = (block: Point): Point => ({ x: block.x + 0.5, y: block.y + 0.5, z: block.z + 0.5 })

const openInventory = async (page: Page): Promise<void> => {
  await page.keyboard.press('KeyE')
  await root(page).waitFor({ state: 'visible' })
}

const openStation = async (page: Page, station: Point): Promise<boolean> => {
  await ensurePointerLock(page)
  await lookAtPoint(page, centreOf(station))
  await page.mouse.down({ button: 'right' })
  await page.mouse.up({ button: 'right' })
  return root(page).waitFor({ state: 'visible', timeout: 5_000 }).then(() => true, () => false)
}

const closeScreen = async (page: Page): Promise<void> => {
  await page.keyboard.press('KeyE')
  await root(page).waitFor({ state: 'hidden' })
  await ensurePointerLock(page)
}

/** Selects the hotbar slot holding inventory slot `index`, moving the stack into the hotbar first if needed. */
const holdSlot = async (page: Page, index: number): Promise<number> => {
  let hotbar = index
  if (index >= HOTBAR_SIZE) {
    const slots = (await autopilotObservation(page)).storage.inventory.slots
    const empty = slots.slice(0, HOTBAR_SIZE).findIndex((stack) => stack === undefined)
    hotbar = empty === -1 ? HOTBAR_SIZE - 1 : empty
    await openInventory(page)
    await slot(page, index).click()
    await slot(page, hotbar).click()
    if (empty === -1) await slot(page, index).click()
    await closeScreen(page)
  }
  await page.keyboard.press(`Digit${String(hotbar + 1)}`)
  return hotbar
}

export const select = async (page: Page, intent: SelectIntent): Promise<AutopilotOutcome> => {
  if (intent.location._tag !== 'Inventory') return { _tag: 'Failed', reason: 'Unavailable' }
  const { slotIndex } = intent.location
  if ((await autopilotObservation(page)).storage.inventory.slots[slotIndex] === undefined) {
    return { _tag: 'Failed', reason: 'MissingItems' }
  }
  return { _tag: 'Completed', selected: { _tag: 'Inventory', slotIndex: await holdSlot(page, slotIndex) } }
}

export const craft = async (page: Page, intent: CraftIntent): Promise<AutopilotOutcome> => {
  if (intent.station === undefined) await openInventory(page)
  else if (!(await openStation(page, intent.station))) return { _tag: 'Failed', reason: 'OutOfReach' }
  const screenWidth = intent.station === undefined ? 2 : 3
  for (const [index, ingredient] of intent.grid.cells.entries()) {
    if (ingredient === undefined) continue
    const source = (await autopilotObservation(page)).storage.inventory.slots
      .findIndex((stack) => stack?.item === ingredient.item)
    if (source === -1) {
      await closeScreen(page)
      return { _tag: 'Failed', reason: 'MissingItems' }
    }
    const cell = Math.floor(index / intent.grid.width) * screenWidth + (index % intent.grid.width)
    await slot(page, source).click()
    await root(page).locator(`[data-region="crafting-grid"] [data-slot-index="${String(cell)}"]`).click({ button: 'right' })
    await slot(page, source).click()
  }
  const before = JSON.stringify((await autopilotObservation(page)).storage.inventory.slots)
  await root(page).locator('[data-mx-ui="crafting-output"]').click()
  const crafted = JSON.stringify((await autopilotObservation(page)).storage.inventory.slots) !== before
  await closeScreen(page)
  return crafted ? { _tag: 'Completed' } : { _tag: 'Failed', reason: 'NoRecipe' }
}

export const smelt = async (page: Page, intent: SmeltIntent): Promise<AutopilotOutcome> => {
  const { operation } = intent
  let selected: number | undefined
  if (operation._tag !== 'CollectOutput') {
    // A furnace slot takes one of the held item per click, so the item has to be held first.
    const source = (await autopilotObservation(page)).storage.inventory.slots.findIndex((stack) => stack?.item === operation.item)
    if (source === -1) return { _tag: 'Failed', reason: 'MissingItems' }
    selected = await holdSlot(page, source)
  }
  if (!(await openStation(page, intent.station))) return { _tag: 'Failed', reason: 'OutOfReach' }
  const before = await autopilotObservation(page)
  if (operation._tag === 'CollectOutput') {
    const total = before.storage.inventory.slots.reduce((sum, stack) => sum + (stack?.count ?? 0), 0)
    await root(page).locator('[data-furnace-slot="output"]').click()
    const after = (await autopilotObservation(page)).storage.inventory.slots
      .reduce((sum, stack) => sum + (stack?.count ?? 0), 0)
    await closeScreen(page)
    return after > total ? { _tag: 'Completed' } : { _tag: 'Failed', reason: 'Unavailable' }
  }
  const target = root(page).locator(`[data-furnace-slot="${operation._tag === 'InsertInput' ? 'input' : 'fuel'}"]`)
  for (let inserted = 0; inserted < operation.count; inserted += 1) await target.click()
  const moved = countOf(before, operation.item) - countOf(await autopilotObservation(page), operation.item)
  const refusal = moved === operation.count ? undefined : await root(page).getByRole('status').textContent()
  await closeScreen(page)
  if (refusal !== undefined) return { _tag: 'Failed', reason: 'NoRecipe', cause: refusal }
  return { _tag: 'Completed', ...(selected === undefined ? {} : { selected: { _tag: 'Inventory', slotIndex: selected } }) }
}

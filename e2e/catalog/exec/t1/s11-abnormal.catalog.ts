import { expect, type Locator, type Page } from '@playwright/test'
import { PNG } from 'pngjs'

import { lookAt } from '../../../drivers/input'
import { ensurePointerLock } from '../../../drivers/navigate'
import { clearDatabase } from '../../../helpers/database'
import { readFixture } from '../../../helpers/open-fixture'
import { autoStartSessions } from '../../../helpers/session'
import { openWorldList, playWorld, worldRow } from '../../../helpers/title'
import { test } from '../../cases/measured'
import { readSave } from '../read-save'
import { waitForWorld } from '../sky-scene'
import {
  advance, cell, countItem, openPlatform, snapshot, useOnto, within, writeRecords, type StoredRecord,
} from './s11-abnormal-scene'

/** The name of the world in fixture F01, which every scene here is built on. */
const WORLD = 'F01 First Steps'

const grounded = (page: Page): Promise<void> =>
  expect(page.locator('#game-canvas')).toHaveAttribute('data-player-grounded', 'true')

const resumeButton = (page: Page): Locator => page.locator('[data-pause-action="resume"]')

/** Leaves the pause menu, which the game opens by itself when the browser takes the pointer away. */
const resumeGame = async (page: Page): Promise<void> => {
  await expect(resumeButton(page)).toBeVisible()
  await resumeButton(page).click({ timeout: 10_000 })
  await expect(resumeButton(page)).toBeHidden()
}

const watchErrors = (page: Page): string[] => {
  const errors: string[] = []
  page.on('pageerror', (error) => { errors.push(error.message) })
  return errors
}

/** The player still answers to the keyboard. */
const expectWalks = async (page: Page, what: string, secs = 0.5): Promise<void> => {
  await ensurePointerLock(page)
  await lookAt(page, 0, 0)
  const from = (await snapshot(page)).pose.feetPosition
  await page.keyboard.down('KeyW')
  await advance(page, secs)
  await page.keyboard.up('KeyW')
  const to = (await snapshot(page)).pose.feetPosition
  expect(Math.hypot(to.x - from.x, to.z - from.z), what).toBeGreaterThan(0.5)
}

type HideableWindow = Window & { __catalogHide?: (minimized: boolean) => void; __catalogShow?: () => void }

/**
 * Does to the page what a browser does to a tab nobody can see: it reports itself
 * hidden, gets no animation frames and loses the pointer. Playwright keeps every
 * page visible, so switching tabs for real does not hide this one.
 */
const installVisibility = (): void => {
  const request = window.requestAnimationFrame.bind(window)
  let hidden = false
  let waiting: FrameRequestCallback[] = []
  window.requestAnimationFrame = (callback) => request((time) => {
    if (hidden) waiting.push(callback)
    else callback(time)
  })
  Object.defineProperty(Document.prototype, 'visibilityState', { configurable: true, get: () => hidden ? 'hidden' : 'visible' })
  Object.defineProperty(Document.prototype, 'hidden', { configurable: true, get: () => hidden })
  const win = window as HideableWindow
  win.__catalogHide = (minimized) => {
    hidden = true
    document.exitPointerLock()
    if (minimized) window.dispatchEvent(new Event('blur'))
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
  }
  win.__catalogShow = () => {
    hidden = false
    document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
    window.dispatchEvent(new Event('focus'))
    const callbacks = waiting
    waiting = []
    for (const callback of callbacks) window.requestAnimationFrame(callback)
  }
}

const HIDDEN_MS = 30_000

for (const { name, minimized } of [{ name: 'a hidden tab', minimized: false }, { name: 'a minimized window', minimized: true }]) {
  test(`Y-01 ${name} comes back without a jump in time`, { tag: ['@catalog:t1/Y-01'] }, async ({ page }) => {
    const errors = watchErrors(page)
    await page.addInitScript(installVisibility)
    await openPlatform(page, { player: { x: 8.5, z: 12.5 } })
    await advance(page, 1)
    const before = await snapshot(page)
    await page.evaluate((value) => { (window as HideableWindow).__catalogHide!(value) }, minimized)
    await page.waitForTimeout(HIDDEN_MS)
    const shownAt = Date.now()
    await page.evaluate(() => { (window as HideableWindow).__catalogShow!() })
    await resumeGame(page)
    await grounded(page)
    const after = await snapshot(page)
    const wallSecs = (Date.now() - shownAt) / 1000
    const passed = after.environmentalContact.simulationElapsedSecs - before.environmentalContact.simulationElapsedSecs
    // The frames just before hiding and just after showing may each run half a second.
    expect(passed, `simulated seconds across ${String(HIDDEN_MS / 1000)} s hidden`).toBeLessThan(5 + wallSecs)
    expect(after.pose.feetPosition, 'the player has not moved').toEqual(before.pose.feetPosition)
    expect(after.vitals.healthPoints).toBe(before.vitals.healthPoints)
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

    await expectWalks(page, 'the player walks after coming back')
    expect(errors, 'uncaught errors').toEqual([])
  })
}

test('Y-02 hammering keys and buttons loses and creates no items', { tag: ['@catalog:t1/Y-02'] }, async ({ page }) => {
  const errors = watchErrors(page)
  // Nothing here can be placed, eaten or worn out, and no hand breaks obsidian this fast.
  const slots = [
    { item: 'diamond', count: 11 }, { item: 'stick', count: 23 }, { item: 'iron_ingot', count: 37 }, { item: 'coal', count: 41 }, { item: 'gold_ingot', count: 5 },
  ] as const
  await openPlatform(page, { player: { x: 8.5, z: 8.5 }, floor: 'obsidian', slots })
  const totals = async (): Promise<Record<string, number>> => {
    const state = await snapshot(page)
    return Object.fromEntries(slots.map(({ item }) => [item, countItem(state, item)
      + state.entities.reduce((total, entity) => total + (entity.item === item ? entity.count ?? 0 : 0), 0)]))
  }
  const before = await totals()
  expect(before).toEqual(Object.fromEntries(slots.map(({ item, count }) => [item, count])))

  // The same clicks, slowly: they do reach the inventory's hotbar row.
  const inventoryOpen = (open: boolean): Promise<void> => expect(page.locator('body')).toHaveAttribute('data-inventory-open', String(open))
  await page.keyboard.press('KeyE')
  await inventoryOpen(true)
  await page.mouse.click(215, 156)
  await page.mouse.click(554, 156)
  expect(await within(page, 3, async () => (await snapshot(page)).inventory.slots[0]?.item, (item) => item !== 'diamond'), 'the first slot after its diamonds are moved').not.toBe('diamond')
  await page.keyboard.press('KeyE')
  await inventoryOpen(false)
  await ensurePointerLock(page)

  const inputs: ReadonlyArray<() => Promise<void>> = [
    () => page.keyboard.press('KeyE'),
    () => page.keyboard.press('Escape'),
    // The inventory's hotbar row. The pause menu has nothing there: its settings would rebind the keys pressed here.
    ...[215, 277, 400, 554].flatMap((x) => [
      () => page.mouse.click(x, 156),
      () => page.mouse.click(x, 156, { button: 'right' as const }),
    ]),
    ...[1, 2, 3, 4, 5].map((digit) => () => page.keyboard.press(`Digit${String(digit)}`)),
    async () => { if (await resumeButton(page).isVisible()) await page.mouse.click(640, 316) },
  ]
  // A fixed sequence, so a failure can be repeated; the generator is the minimal standard one.
  let seed = 20261225
  for (let count = 0; count < 400; count += 1) {
    seed = (seed * 48271) % 2147483647
    await inputs[seed % inputs.length]!()
  }

  for (let attempt = 0; attempt < 6; attempt += 1) {
    // A menu the last inputs closed is still on the page for a moment.
    await page.waitForTimeout(1_000)
    if (await resumeButton(page).isVisible()) await resumeButton(page).click({ timeout: 10_000 })
    else if (await page.locator('body').getAttribute('data-inventory-open') === 'true') await page.keyboard.press('KeyE')
    else break
  }
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await inventoryOpen(false)
  await advance(page, 1)
  expect(await totals(), 'items held and dropped').toEqual(before)
  await expectWalks(page, 'the game still takes input')
  expect(errors, 'uncaught errors').toEqual([])
})

test('Y-03 a world open in one tab cannot be entered from another', { tag: ['@catalog:t1/Y-03'] }, async ({ page, context }) => {
  await openPlatform(page, { player: { x: 8.5, z: 8.5 }, slots: [{ item: 'stone', count: 16 }] })
  const second = await context.newPage()
  const errors = [page, second].map(watchErrors)
  await autoStartSessions(second)
  await second.goto('/')
  const title = second.locator('[data-screen="S01"]')
  await expect(title).toHaveAttribute('data-screen-state', 'lockedElsewhere')
  await expect(title).toContainText(`${WORLD} は別のタブで開かれています`)
  await openWorldList(second)
  const row = worldRow(second, WORLD)
  const play = row.getByRole('button', { name: /遊ぶ$/u })
  await expect(row).toContainText('別のタブで開かれています')
  await expect(play).toBeDisabled()
  await play.click({ force: true })
  await second.waitForTimeout(2_000)
  await expect(second.locator('body'), 'the second tab is still at the title').toHaveAttribute('data-mc-compose-route', 'title')

  await page.bringToFront()
  // Opening the second tab took the pointer from the first, which paused it.
  await resumeGame(page)
  await ensurePointerLock(page)
  const edit = cell(6, 6)
  await useOnto(page, edit)
  expect(await within(page, 3, async () => countItem(await snapshot(page), 'stone'), (count) => count === 15), 'stones held after placing one').toBe(15)
  expect((await readSave(page)).blockAt('overworld', edit), 'the edit in the save').toMatchObject({ block: 'stone' })
  await page.close()

  await second.reload()
  await openWorldList(second)
  await playWorld(worldRow(second, WORLD))
  await waitForWorld(second)
  await grounded(second)
  expect((await readSave(second)).blockAt('overworld', edit), 'the edit once the world is opened again').toMatchObject({ block: 'stone' })
  expect(countItem(await snapshot(second), 'stone'), 'stones held once the world is opened again').toBe(15)
  expect(errors.flat(), 'uncaught errors').toEqual([])
})

type ContextLossWindow = Window & { __catalogContext?: { readonly restore: () => void } }

const loseContext = (page: Page): Promise<void> => page.locator('#game-canvas').evaluate((canvas) => {
  const gl = (canvas as HTMLCanvasElement).getContext('webgl2')
  const extension = gl?.getExtension('WEBGL_lose_context')
  if (extension === null || extension === undefined) throw new Error('this browser cannot lose a WebGL context on request')
  ;(window as ContextLossWindow).__catalogContext = { restore: () => extension.restoreContext() }
  extension.loseContext()
})

/** How many different colours the middle of the game view shows; a canvas nothing draws on shows one. */
const colours = async (page: Page): Promise<number> => {
  const { data } = PNG.sync.read(await page.screenshot({ clip: { x: 340, y: 160, width: 600, height: 320 } }))
  const seen = new Set<number>()
  for (let index = 0; index < data.length; index += 4) seen.add(data.readUIntBE(index, 3))
  return seen.size
}

test('Y-04 the world is drawn again after the WebGL context comes back', { tag: ['@catalog:t1/Y-04'] }, async ({ page }) => {
  const errors = watchErrors(page)
  await openPlatform(page, { player: { x: 8.5, z: 12.5 }, floor: 'grass_block' })
  await lookAt(page, 0, -0.5)
  await advance(page, 1)
  const before = await colours(page)
  expect(before, 'colours before').toBeGreaterThan(20)

  await loseContext(page)
  await expect(page.locator('[data-pause-error]')).toHaveText('画面を復元しています')
  await page.waitForTimeout(1_000)
  await page.evaluate(() => { (window as ContextLossWindow).__catalogContext!.restore() })
  await page.waitForTimeout(1_000)
  await expect(page.locator('[data-screen="S30"]:visible'), 'no crash screen').toHaveCount(0)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  // The game paused itself while the picture was gone.
  await resumeGame(page)
  await ensurePointerLock(page)
  await lookAt(page, 0, -0.5)
  await advance(page, 2)
  expect(await colours(page), `colours after; ${String(before)} before`).toBeGreaterThan(before / 2)
  await expectWalks(page, 'the game still takes input')
  expect(errors, 'uncaught errors').toEqual([])
})

test('Y-04 a WebGL context that never comes back ends in a stated crash', { tag: ['@catalog:t1/Y-04'] }, async ({ page }) => {
  await openPlatform(page, { player: { x: 8.5, z: 8.5 } })
  const crash = page.locator('[data-screen="S30"][data-screen-state="crash"]')
  await expect(crash).toBeHidden()
  await loseContext(page)
  // The game first waits for the context; a crash with another cause would not say so.
  await expect(page.locator('[data-pause-error]')).toHaveText('画面を復元しています')
  await expect(crash).toBeHidden()
  await expect(crash).toBeVisible({ timeout: 30_000 })
})

/** Cuts the longest text or list of a record's payload in half, as an interrupted write would. */
const cut = ({ key, envelope }: StoredRecord): StoredRecord => {
  const { payload, ...rest } = envelope as { readonly payload: Record<string, unknown> }
  const [name, value] = Object.entries(payload)
    .filter((entry): entry is [string, string | unknown[]] => typeof entry[1] === 'string' || Array.isArray(entry[1]))
    .sort(([, left], [, right]) => right.length - left.length)[0]!
  expect(value.length, `${key}: there is something to cut in ${name}`).toBeGreaterThan(1)
  return { key, envelope: { ...rest, payload: { ...payload, [name]: value.slice(0, Math.floor(value.length / 2)) } } }
}

for (const part of ['head', 'chunk'] as const) {
  test(`Y-05 a damaged ${part} is explained and leaves other worlds playable`, { tag: ['@catalog:t1/Y-05'] }, async ({ page }) => {
    const errors = watchErrors(page)
    const [damaged, healthy] = [readFixture('F03'), readFixture('F01')]
    const isTarget = ({ key }: StoredRecord): boolean => part === 'head' ? key.endsWith('/head') : key.includes('/chunk/')
    expect(damaged.records.filter(isTarget)).toHaveLength(1)
    await clearDatabase(page)
    await writeRecords(page, [...damaged.records.map((record) => isTarget(record) ? cut(record) : record), ...healthy.records])
    await autoStartSessions(page)

    await page.goto(`/?session=${damaged.sessionId}`)
    await expect(page.getByTestId('title-screen')).toBeVisible({ timeout: 120_000 })
    await expect(page.locator('#title-status')).toBeVisible()
    await expect(page.locator('#title-status')).toHaveText(/\S/u)

    await openWorldList(page)
    await playWorld(worldRow(page, WORLD))
    await waitForWorld(page)
    await expect(page.locator('body')).toHaveAttribute('data-session-id', healthy.sessionId)
    // This save starts in water, where the player moves slowly and touches no ground.
    await expectWalks(page, 'the player moves in the healthy world', 2)
    expect((await snapshot(page)).dead).toBe(false)
    expect(errors, 'uncaught errors').toEqual([])
  })
}

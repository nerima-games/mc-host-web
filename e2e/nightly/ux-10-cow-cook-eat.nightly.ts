import { expect, test, type Page } from '@playwright/test'
import { lockPointer, lookAt } from '../drivers/input'
import { feet, lookAtPoint, walkTo } from '../drivers/navigate'
import { observe } from '../drivers/observe'
import { openFixture } from '../helpers/open-fixture'

type Snapshot = {
  entities: Array<{ kind: string; feetPosition: { x: number; y: number; z: number } }>
  inventory: { slots: Array<{ item: string; count: number } | null> }
  vitals: { hungerPoints: number; maxHungerPoints: number }
}

declare global {
  interface Window { __ux10?: { running: boolean; eatenFrame: number | null; hungerFrame: number | null } }
}

const snapshot = (page: Page): Promise<Snapshot> => observe<Snapshot>(page, 'gameplay.snapshot')
const count = (state: Snapshot, item: string): number => state.inventory.slots.reduce((sum, slot) => sum + (slot?.item === item ? slot.count : 0), 0)

test('cow, cooking and eating raise hunger within one frame', { tag: ['@ux:10', '@measured'] }, async ({ page }, testInfo) => {
  const steps: Array<{ name: string; ms: number; result: 'pass' | 'fail' }> = []
  const started = Date.now()
  let stepStarted = started
  let stepName = '牛を倒す'
  let cookedAndAte = false
  try {
    await openFixture(page, 'F16')
    await lockPointer(page)
    const home = await feet(page)
    const furnaceFace = { x: home.x, y: home.y + 0.5, z: home.z + 2.5 }
    const cow = async () => (await snapshot(page)).entities.find((entity) => entity.kind === 'cow')
    const huntDeadline = Date.now() + 180_000
    let carcass = (await cow())?.feetPosition
    expect(carcass, 'the fixture places a cow').toBeDefined()
    for (let target = await cow(); target !== undefined && Date.now() < huntDeadline; target = await cow()) {
      carcass = target.feetPosition
      await walkTo(page, carcass, { within: 2, timeoutMs: huntDeadline - Date.now() })
      const standing = await cow()
      if (standing === undefined) break
      await lookAtPoint(page, { ...standing.feetPosition, y: standing.feetPosition.y + 0.7 })
      await page.mouse.down()
      await page.mouse.up()
      await page.waitForTimeout(600)
    }
    expect(await cow(), 'the cow must be killed').toBeUndefined()
    await walkTo(page, carcass!, { within: 0.5, timeoutMs: huntDeadline - Date.now(), until: async () => count(await snapshot(page), 'beef') > 0 })
    await expect.poll(async () => count(await snapshot(page), 'beef'), { message: 'the cow must drop beef that is picked up' }).toBeGreaterThan(0)
    steps.push({ name: stepName, ms: Date.now() - stepStarted, result: 'pass' })
    stepName = '焼いて食べる'
    stepStarted = Date.now()
    expect(await walkTo(page, home, { within: 0.5, timeoutMs: 60_000 }), 'walk back to the furnace').toBe(true)
    const raw = await snapshot(page)
    const beefSlot = raw.inventory.slots.findIndex((item, index) => index < 9 && item?.item === 'beef')
    expect(beefSlot, 'beef must be in the hotbar').toBeGreaterThanOrEqual(0)
    await page.keyboard.press(`Digit${String(beefSlot + 1)}`)
    await lookAtPoint(page, furnaceFace)
    await page.mouse.down({ button: 'right' })
    await page.mouse.up({ button: 'right' })
    const inventory = page.locator('#inventory-root')
    await expect(inventory).toBeVisible()
    const input = inventory.locator('[data-furnace-slot="input"]')
    const fuel = inventory.locator('[data-furnace-slot="fuel"]')
    const output = inventory.locator('[data-furnace-slot="output"]')
    await input.click()
    await expect.poll(async () => count(await snapshot(page), 'beef'), { message: 'beef must enter the furnace' }).toBe(count(raw, 'beef') - 1)
    await page.keyboard.press('KeyE')
    await page.keyboard.press('Digit1')
    await lockPointer(page)
    await page.mouse.down({ button: 'right' })
    await page.mouse.up({ button: 'right' })
    await expect(inventory).toBeVisible()
    await fuel.click()
    await expect.poll(async () => count(await snapshot(page), 'coal'), { message: 'coal must enter the furnace' }).toBe(15)
    await expect(output).toHaveAttribute('aria-label', /: 焼いた牛肉、[1-9]\d* 個$/, { timeout: 60_000 })
    await output.click()
    await page.keyboard.press('KeyE')
    await lockPointer(page)
    const hungerDeadline = Date.now() + 300_000
    while ((await snapshot(page)).vitals.hungerPoints >= (await snapshot(page)).vitals.maxHungerPoints && Date.now() < hungerDeadline) {
      await page.keyboard.press('Space')
      await page.waitForTimeout(300)
    }
    const before = await snapshot(page)
    expect(before.vitals.hungerPoints, 'hunger must decrease before eating').toBeLessThan(before.vitals.maxHungerPoints)
    const slot = before.inventory.slots.findIndex((item, index) => index < 9 && item?.item === 'cooked_beef')
    expect(slot, 'cooked beef must be in the hotbar').toBeGreaterThanOrEqual(0)
    await page.keyboard.press(`Digit${String(slot + 1)}`)
    // Look away from the furnace so the right button eats instead of opening it.
    await lookAt(page, 0, 0)
    const label = page.locator('[aria-label^="満腹度 "]').first()
    const beforeLabel = await label.getAttribute('aria-label').catch(() => null)
    await page.evaluate(({ index, initialLabel }) => {
      const marks = { running: true, eatenFrame: null as number | null, hungerFrame: null as number | null }
      window.__ux10 = marks
      const slot = document.querySelectorAll('[data-mx-ui="hotbar"] [data-mx-ui="slot"]')[index]
      if (slot === undefined) throw new Error('Missing cooked beef hotbar slot')
      const initialSlot = slot.getAttribute('aria-label')
      let frame = 0
      const sample = (): void => {
        frame += 1
        if (marks.eatenFrame === null && slot.getAttribute('aria-label') !== initialSlot) marks.eatenFrame = frame
        const hunger = document.querySelector('[aria-label^="満腹度 "]')?.getAttribute('aria-label') ?? null
        if (marks.hungerFrame === null && hunger !== initialLabel) marks.hungerFrame = frame
        if (marks.running) requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    }, { index: slot, initialLabel: beforeLabel })
    await page.mouse.down({ button: 'right' })
    await expect.poll(async () => count(await snapshot(page), 'cooked_beef'), { timeout: 15_000 }).toBeLessThan(count(before, 'cooked_beef'))
    await page.mouse.up({ button: 'right' })
    if (beforeLabel === null || !/^満腹度 \d+ \/ 20$/.test(beforeLabel)) throw new Error('観測点の欠落: 値つきの満腹度 aria-label（担当: S2-D1）')
    await expect.poll(() => label.getAttribute('aria-label')).not.toBe(beforeLabel)
    const afterLabel = await label.getAttribute('aria-label')
    const marks = await page.evaluate(() => {
      const value = window.__ux10
      if (value === undefined) throw new Error('Missing frame observations')
      value.running = false
      return value
    })
    const beforeFood = /^満腹度 (\d+) \/ 20$/.exec(beforeLabel)
    const afterFood = afterLabel === null ? null : /^満腹度 (\d+) \/ 20$/.exec(afterLabel)
    expect(afterFood, 'numeric hunger after eating').not.toBeNull()
    expect(Number(afterFood![1])).toBeGreaterThan(Number(beforeFood![1]))
    expect(marks.eatenFrame, 'food consumption frame').not.toBeNull()
    expect(marks.hungerFrame, 'hunger update frame').not.toBeNull()
    expect(marks.hungerFrame! - marks.eatenFrame!).toBeGreaterThanOrEqual(0)
    expect(marks.hungerFrame! - marks.eatenFrame!).toBeLessThanOrEqual(1)
    expect(await page.evaluate(() => (window.__NERIMA_GAMES_QA__ as { stateChangingQaCommands: number } | undefined)?.stateChangingQaCommands)).toBe(0)
    cookedAndAte = true
  } finally {
    steps.push({ name: stepName, ms: Date.now() - stepStarted, result: cookedAndAte ? 'pass' : 'fail' })
    testInfo.annotations.push({ type: 'status-steps', description: JSON.stringify(steps) })
    testInfo.annotations.push({ type: 'status-value', description: cookedAndAte ? '牛を倒してから食べるまで完了' : `${stepName}の区間で未達` })
    testInfo.annotations.push({ type: 'status-threshold', description: '満腹度増加・食事完了から 1 フレーム以内' })
    const qaCommands = await page.evaluate(() => (window.__NERIMA_GAMES_QA__ as { stateChangingQaCommands: number } | undefined)?.stateChangingQaCommands)
    if (qaCommands !== undefined) testInfo.annotations.push({ type: 'qa-state-changes', description: String(qaCommands) })
  }
})

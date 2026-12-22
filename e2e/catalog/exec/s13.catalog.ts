import { stripVTControlCharacters } from 'node:util'

import { expect, type Locator, type Page } from '@playwright/test'

import { callQa } from '../../helpers/qa'
import { startGameSession } from '../../helpers/session'
import { test } from '../cases/measured'

type Snapshot = { readonly pose: { readonly feetPosition: { readonly x: number; readonly y: number; readonly z: number } } }

const SIZES = [{ width: 1280, height: 720 }, { width: 390, height: 844 }, { width: 3840, height: 2160 }] as const

const snapshot = (page: Page): Promise<Snapshot> => callQa<Snapshot>(page, 'gameplay.snapshot')

/** A failed combination fails the case; an unchecked one keeps a clean run at not-run. */
const conclude = (checked: number, defects: readonly string[], uncovered: string): void => {
  test.info().annotations.push({ type: 'catalog-checked', description: `${String(checked)} checks, ${String(defects.length)} failed` })
  expect(defects, `${String(defects.length)} of ${String(checked)} checks failed`).toEqual([])
  test.skip(true, `checked ${String(checked)}, none failed; not checked: ${uncovered}`)
}

const checker = () => {
  const defects: string[] = []
  let checked = 0
  return {
    defects,
    count: () => checked,
    check: async (label: string, probe: () => Promise<unknown>): Promise<void> => {
      checked += 1
      try {
        await probe()
      } catch (error) {
        defects.push(`${label}: ${stripVTControlCharacters(String(error)).replace(/\s+/g, ' ').slice(0, 300)}`)
      }
    },
  }
}

const boot = async (page: Page, session: string): Promise<void> => {
  await startGameSession(page, session)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running', { timeout: 120_000 })
  await callQa(page, 'gameplay.seedSmokeGroundingEncounter')
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-player-grounded', 'true', { timeout: 60_000 })
}

const moves = async (page: Page, act: () => Promise<void>, release: () => Promise<void>, axis: 'horizontal' | 'up'): Promise<void> => {
  await callQa(page, 'gameplay.seedSmokeGroundingEncounter')
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-player-grounded', 'true', { timeout: 60_000 })
  const from = (await snapshot(page)).pose.feetPosition
  await act()
  try {
    await expect.poll(async () => {
      const to = (await snapshot(page)).pose.feetPosition
      return axis === 'up' ? to.y - from.y : Math.hypot(to.x - from.x, to.z - from.z)
    }, { timeout: 30_000, intervals: [50] }).toBeGreaterThan(0.3)
  } finally {
    await release()
  }
}

const holdKey = (page: Page, code: string, axis: 'horizontal' | 'up' = 'horizontal'): Promise<void> =>
  moves(page, () => page.keyboard.down(code), () => page.keyboard.up(code), axis)

const openSettings = async (page: Page): Promise<Locator> => {
  await page.goto('/')
  await page.locator('[data-menu-entry="settings"]').click()
  const root = page.getByTestId('settings-root')
  await expect(root).toBeVisible()
  return root
}

const installGamepad = async (page: Page): Promise<(pressed: readonly number[]) => Promise<void>> => {
  await page.addInitScript(() => {
    const state = { pressed: [] as number[], polls: 0 }
    Reflect.set(window, '__CATALOG_PAD__', state)
    Object.defineProperty(navigator, 'getGamepads', {
      configurable: true,
      value: () => {
        state.polls += 1
        return [{
          axes: [0, 0, 0, 0], connected: true, id: 'catalog-pad', index: 0, mapping: 'standard', timestamp: performance.now(),
          buttons: Array.from({ length: 17 }, (_, index) => ({
            pressed: state.pressed.includes(index), touched: state.pressed.includes(index), value: state.pressed.includes(index) ? 1 : 0,
          })),
        }]
      },
    })
  })
  // Two polls later the host has handled a whole frame with the new state.
  return async (pressed) => {
    const before = await page.evaluate((next) => {
      const state = Reflect.get(window, '__CATALOG_PAD__') as { pressed: number[]; polls: number }
      state.pressed = [...next]
      return state.polls
    }, pressed)
    await expect.poll(() => page.evaluate(() => (Reflect.get(window, '__CATALOG_PAD__') as { polls: number }).polls))
      .toBeGreaterThanOrEqual(before + 2)
  }
}

test('G-16 gamepad buttons act as bound', { tag: ['@catalog:t2/G-16'] }, async ({ page }) => {
  const pad = await installGamepad(page)
  await boot(page, 'catalog-s13-g16')
  const body = page.locator('body')
  const results = checker()
  const tap = async (index: number): Promise<void> => { await pad([index]); await pad([]) }

  await results.check('a jumps', () => moves(page, () => pad([0]), () => pad([]), 'up'))
  for (const [index, name] of [[12, 'dpadUp'], [13, 'dpadDown'], [14, 'dpadLeft'], [15, 'dpadRight']] as const) {
    await results.check(`${name} moves`, () => moves(page, () => pad([index]), () => pad([]), 'horizontal'))
  }
  await results.check('back opens and closes the inventory', async () => {
    await tap(8)
    await expect(body).toHaveAttribute('data-inventory-open', 'true')
    await tap(8)
    await expect(body).toHaveAttribute('data-inventory-open', 'false')
  })
  await results.check('start pauses and resumes', async () => {
    await tap(9)
    await expect(body).toHaveAttribute('data-session-paused', 'true')
    await tap(9)
    await expect(body).toHaveAttribute('data-session-paused', 'false')
  })
  // The host leaves x and y unbound, and mc-render binds nothing to rightStick and home.
  for (const [index, name] of [[2, 'x'], [3, 'y'], [11, 'rightStick'], [16, 'home']] as const) {
    await results.check(`${name} is unbound`, async () => {
      await tap(index)
      await expect(body).toHaveAttribute('data-session-paused', 'false')
      await expect(body).toHaveAttribute('data-inventory-open', 'false')
    })
  }
  conclude(results.count(), results.defects, 'sneak, sprint, shoulder hotbar slots, trigger attack and use')
})

test('G-15 actions work from the keyboard and after rebinding', { tag: ['@catalog:t2/G-15'] }, async ({ page }) => {
  await boot(page, 'catalog-s13-g15')
  const body = page.locator('body')
  const results = checker()
  for (const code of ['KeyW', 'KeyS', 'KeyA', 'KeyD']) await results.check(`${code} moves`, () => holdKey(page, code))
  await results.check('Space jumps', () => holdKey(page, 'Space', 'up'))
  await results.check('E opens and closes the inventory', async () => {
    await page.keyboard.press('KeyE')
    await expect(body).toHaveAttribute('data-inventory-open', 'true')
    await page.keyboard.press('KeyE')
    await expect(body).toHaveAttribute('data-inventory-open', 'false')
  })
  await results.check('rebound moveForward moves', async () => {
    await openSettings(page)
    const binding = page.locator('[data-binding-action="moveForward"]')
    await binding.click()
    await page.keyboard.press('KeyI')
    await expect(binding).toHaveText('KeyI')
    await expect(body).toHaveAttribute('data-player-settings-persistence', 'saved')
    await boot(page, 'catalog-s13-g15-rebound')
    await holdKey(page, 'KeyI')
  })
  conclude(results.count(), results.defects, 'sneak, sprint, chat, attack, use, pick block, hotbar keys, touch, gamepad (see G-16), rebinding of other actions')
})

test('G-17 settings apply, persist across reload, and stay in range', { tag: ['@catalog:t2/G-17'] }, async ({ page }) => {
  const results = checker()
  await openSettings(page)
  const controls = [
    ['[data-render-distance]', 'max'], ['[data-sensitivity]', '175'], ['[data-master]', '42'], ['[data-sfx]', '23'],
    ['[data-audio-enabled]', false], ['[data-captions-enabled]', false], ['[data-show-fps]', true],
    ['[data-ui-scale]', '1.25'], ['select[data-color-vision]', 'protanopia'], ['[data-reduced-motion]', 'reduced'], ['[data-language]', 'en'],
  ] as const
  const wanted = new Map<string, string>()
  for (const [selector, value] of controls) {
    await results.check(`${selector} accepts a change`, async () => {
      const control = page.locator(selector)
      if (typeof value === 'boolean') {
        await control.setChecked(value)
        wanted.set(selector, String(value))
      } else {
        const next = value === 'max' ? await control.getAttribute('max') ?? '' : value
        if (await control.evaluate((element) => element.tagName === 'SELECT')) await control.selectOption(next)
        else await control.fill(next)
        wanted.set(selector, next)
      }
      await expect(page.locator('body')).toHaveAttribute('data-player-settings-persistence', 'saved')
    })
  }
  await openSettings(page)
  for (const [selector, value] of wanted) {
    await results.check(`${selector} survives a reload`, async () => {
      const control = page.locator(selector)
      if (value === 'true' || value === 'false') await expect(control).toBeChecked({ checked: value === 'true' })
      else await expect(control).toHaveValue(value)
    })
  }
  for (const selector of ['[data-render-distance]', '[data-sensitivity]', '[data-master]', '[data-sfx]']) {
    await results.check(`${selector} clamps an out-of-range value`, async () => {
      const [value, max] = await page.locator(selector).evaluate((element) => {
        const input = element as HTMLInputElement
        input.value = '100000'
        return [Number(input.value), Number(input.max)]
      })
      expect(value).toBeLessThanOrEqual(max!)
    })
  }
  conclude(results.count(), results.defects, 'in-game effect of each setting, out-of-range stored records')
})

type Results = ReturnType<typeof checker>

const onScreen = async (page: Page, target: Locator): Promise<void> => {
  await expect(target).toBeVisible()
  await expect(target).toBeInViewport({ ratio: 0.99 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
}

/** Title, settings, inventory and pause: open, fit the viewport, close, by keyboard and by pointer. */
const sweepScreens = async (page: Page, results: Results, session: string): Promise<void> => {
  const body = page.locator('body')
  for (const size of SIZES) {
    const at = `${String(size.width)}x${String(size.height)}`
    await page.setViewportSize(size)
    await results.check(`title menu fits ${at}`, async () => {
      await page.goto('/')
      await onScreen(page, page.locator('[data-menu-entry="settings"]'))
    })
    await results.check(`settings by keyboard ${at}`, async () => {
      await page.goto('/')
      await page.locator('[data-menu-entry="settings"]').focus()
      await page.keyboard.press('Enter')
      await onScreen(page, page.locator('[data-settings-close]'))
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('settings-root')).toBeHidden()
    })
    await results.check(`settings by pointer ${at}`, async () => {
      await openSettings(page)
      await page.locator('[data-settings-close]').click()
      await expect(page.getByTestId('settings-root')).toBeHidden()
    })
    await results.check(`inventory by keyboard ${at}`, async () => {
      await boot(page, `${session}-${at}`)
      await page.keyboard.press('KeyE')
      await expect(body).toHaveAttribute('data-inventory-open', 'true')
      await onScreen(page, page.locator('#inventory-root > *').first())
      await page.keyboard.press('Escape')
      await expect(body).toHaveAttribute('data-inventory-open', 'false')
    })
    await results.check(`pause by keyboard ${at}`, async () => {
      await page.keyboard.press('Escape')
      await onScreen(page, page.getByTestId('resume-button'))
      await onScreen(page, page.getByTestId('save-quit-button'))
      await page.getByTestId('resume-button').click()
      await expect(page.getByTestId('pause-overlay')).toBeHidden()
    })
  }
}

for (const [id, uncovered] of [
  ['t2/G-18', 'the other UI screens (crafting table, furnace, chest, anvil, enchanting, brewing, trade, creative, death), touch'],
  ['t2/M-02', 'gamepad, touch, Firefox, WebKit'],
  ['t3/X-08', 'the other UI screens, gamepad, touch, Firefox, WebKit'],
] as const) {
  test(`${id} screens open, fit and close at three resolutions`, { tag: [`@catalog:${id}`] }, async ({ page }) => {
    const results = checker()
    await sweepScreens(page, results, `catalog-s13-${id.slice(3).toLowerCase()}`)
    conclude(results.count(), results.defects, uncovered)
  })
}

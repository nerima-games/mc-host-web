import { expect, test } from '@playwright/test'

import { callQa, callQaWithFrames } from './helpers/qa'
import { lockOnCanvas, startWorld } from './helpers/screens'
import { waitForSimulationProgress } from './helpers/simulation-wait'

test('shows the hunger warning when a hungry player tries to sprint', async ({ page }) => {
  await startWorld(page)
  await callQa(page, 'gameplay.setPose', 2)
  const result = await page.evaluate(async () => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as {
      dispatch: (namespace: string, operation: string, input: unknown) => Promise<unknown>
    }
    return qa.dispatch('screens.debug', 'setVitals', { health: 20, hunger: 6, oxygen: 10 })
  })
  expect(result).toMatchObject({ _tag: 'Success' })
  const feedback = page.locator('[data-screen="S33"][data-screen-state="hungerNoSprint"]')
  await expect(feedback).toHaveCount(0)
  await lockOnCanvas(page)
  await page.keyboard.down('ControlLeft')
  await page.keyboard.down('KeyW')
  await expect(feedback).toBeVisible()
  await page.keyboard.up('KeyW')
  await page.keyboard.up('ControlLeft')
})

test('shows no arrows while an empty bow is held and clears it on release', async ({ page }) => {
  await startWorld(page)
  const result = await page.evaluate(async () => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as {
      dispatch: (namespace: string, operation: string, input: unknown) => Promise<unknown>
    }
    return qa.dispatch('screens.debug', 'give', { item: 'bow', count: 1 })
  })
  expect(result).toMatchObject({ _tag: 'Success' })
  await page.keyboard.press('Digit1')
  await lockOnCanvas(page)
  await page.mouse.down({ button: 'right' })
  const feedback = page.locator('[data-screen="S33"][data-screen-state="bow"]')
  await expect(feedback).toContainText('矢がありません')
  await page.mouse.up({ button: 'right' })
  await expect(feedback).toHaveCount(0)
})

test('a golden apple applies absorption before it is presented', async ({ page }) => {
  await startWorld(page)
  const result = await page.evaluate(async () => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as {
      dispatch: (namespace: string, operation: string, input: unknown) => Promise<unknown>
    }
    return qa.dispatch('screens.debug', 'give', { item: 'golden_apple', count: 1 })
  })
  expect(result).toMatchObject({ _tag: 'Success' })
  await page.keyboard.press('Digit1')
  await lockOnCanvas(page)
  await page.mouse.down({ button: 'right' })
  type Snapshot = { statusEffects: { absorptionHealthPoints?: number } }
  const after = await waitForSimulationProgress(page, () => callQaWithFrames<Snapshot>(page, 'gameplay.snapshot'),
    (snapshot) => (snapshot.statusEffects.absorptionHealthPoints ?? 0) > 0, { description: 'golden apple absorption' })
  await page.mouse.up({ button: 'right' })
  expect(after.statusEffects.absorptionHealthPoints).toBeGreaterThan(0)
  await expect(page.locator('[data-screen="S33"][data-screen-state="absorption"]')).toBeVisible()
})

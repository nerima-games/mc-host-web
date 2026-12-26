import { expect, test } from '@playwright/test'

import { callQa } from './helpers/qa'
import { lockOnCanvas, startWorld } from './helpers/screens'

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

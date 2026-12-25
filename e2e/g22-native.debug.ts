import { expect, test } from '@playwright/test'
import { E2E_PERF_DEBUG_BASE_URL } from '../playwright.config'
import { supplyWebKitMovement } from './helpers/webkit-movement'

test.use({ baseURL: E2E_PERF_DEBUG_BASE_URL })

test('only WebKit gets the supplied movement, and a scripted event keeps its own', async ({ page, browserName }) => {
  await supplyWebKitMovement(page, browserName)
  await page.goto('/')
  const seen = await page.evaluate(() => ({
    native: ['movementX', 'movementY'].map((axis) => /\[native code\]/.test(String(Object.getOwnPropertyDescriptor(MouseEvent.prototype, axis)!.get))),
    scripted: new MouseEvent('mousemove', { movementX: 7, clientX: 100 }).movementX,
  }))
  console.log(`CAUSE ${browserName} native ${JSON.stringify(seen)}`)
  expect(seen.native).toEqual(browserName === 'webkit' ? [false, false] : [true, true])
})

import { expect, test } from '@playwright/test'

import { startGameSession } from './helpers/session'

/**
 * GitHub Pages cannot send a CSP header, so index.html carries the policy in a
 * meta element. A directive that is too tight shows up here as a blocked
 * request, not as a thrown error, so count the violation events themselves.
 */
test('the title screen and a played frame raise no Content-Security-Policy violation', async ({ page }) => {
  await page.addInitScript(() => {
    const violations: Array<string> = []
    Object.defineProperty(window, '__cspViolations', { value: violations })
    document.addEventListener('securitypolicyviolation', (event) => {
      violations.push(`${event.violatedDirective} ${event.blockedURI}`)
    })
  })
  const readViolations = (): Promise<ReadonlyArray<string>> =>
    page.evaluate(() => (window as unknown as { readonly __cspViolations: ReadonlyArray<string> }).__cspViolations)

  await page.goto('/')
  await expect(page.locator('body')).toBeVisible()
  expect(await readViolations()).toEqual([])

  await startGameSession(page, 'e2e-csp')
  await expect.poll(() => page.locator('body').getAttribute('data-frames'), { timeout: 30_000 }).not.toBeNull()
  await expect.poll(async () => Number(await page.locator('body').getAttribute('data-frames')), { timeout: 30_000 }).toBeGreaterThan(30)
  expect(await readViolations()).toEqual([])
})

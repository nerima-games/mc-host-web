import { expect, test } from '@playwright/test'

import { E2E_DEV_BASE_URL } from '../playwright.config'

test.use({
  launchOptions: async ({ launchOptions }, use) => {
    await use({ ...launchOptions, ignoreDefaultArgs: ['--disable-back-forward-cache'] })
  },
})

const fixture = `${E2E_DEV_BASE_URL}/test/fixtures/hd-m1-lifecycle.html`
const call = (method: string, sessionId: string, database: string): string =>
  `import('/test/fixtures/hd-m1-lifecycle-browser.ts').then((fixture) => fixture.${method}(${JSON.stringify(sessionId)}, ${JSON.stringify(database)}))`

test('a destroyed page releases its lock while the index write is pending', async ({ page, context }) => {
  const sessionId = `hd-m1-${crypto.randomUUID()}`
  const database = `hd-m1-${sessionId}`
  await page.goto(fixture)
  await page.evaluate(call('begin', sessionId, database))
  await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), `${sessionId}:blocked`)).toBe('true')
  const next = await context.newPage()
  await next.goto(fixture)
  expect(await next.evaluate(call('isAvailable', sessionId, database))).toBe(false)
  await page.close()
  await expect.poll(() => next.evaluate(call('isAvailable', sessionId, database))).toBe(true)
  expect(await next.evaluate(call('adoptAndDelete', sessionId, database))).toEqual({ saved: false, indexed: false })
})

test('a bfcache restore reloads before the next page deletes the world', async ({ page, context }) => {
  const sessionId = `hd-m1-${crypto.randomUUID()}`
  const database = `hd-m1-${sessionId}`
  await page.goto(fixture)
  await page.evaluate(call('begin', sessionId, database))
  await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), `${sessionId}:blocked`)).toBe('true')
  const next = await context.newPage()
  await next.goto(fixture)
  await page.goto(`${fixture}?next=1`)
  expect(await next.evaluate((key) => localStorage.getItem(key), `${sessionId}:hide`)).toBe('true')
  expect(await next.evaluate(call('isAvailable', sessionId, database))).toBe(false)
  await page.goBack()
  await expect.poll(() => next.evaluate((key) => localStorage.getItem(key), `${sessionId}:show`)).toBe('true')
  await expect.poll(() => next.evaluate(call('isAvailable', sessionId, database))).toBe(true)
  expect(await next.evaluate(call('adoptAndDelete', sessionId, database))).toEqual({ saved: false, indexed: false })
})

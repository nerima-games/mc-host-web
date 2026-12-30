import { expect, test } from '@playwright/test'

import { E2E_DEV_BASE_URL } from '../playwright.config'

test.use({
  channel: 'chromium',
  launchOptions: async ({ launchOptions }, use) => {
    await use({ ...launchOptions, ignoreDefaultArgs: ['--disable-back-forward-cache'] })
  },
})

const fixture = `${E2E_DEV_BASE_URL}/test/fixtures/hd-m1-lifecycle.html`
const call = (method: string, sessionId: string, database: string): string =>
  `import('/test/fixtures/hd-m1-lifecycle-browser.ts').then((fixture) => fixture.${method}(${JSON.stringify(sessionId)}, ${JSON.stringify(database)}))`

for (const start of ['begin', 'beginTransaction'] as const) test(`a destroyed page releases its lock while ${start} is pending`, async ({ page, context }) => {
  const sessionId = `hd-m1-${crypto.randomUUID()}`
  const database = `hd-m1-${sessionId}`
  await page.goto(fixture)
  await page.evaluate(call(start, sessionId, database))
  await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), `${sessionId}:blocked`)).toBe('true')
  const next = await context.newPage()
  await next.goto(fixture)
  expect(await next.evaluate(call('isAvailable', sessionId, database))).toBe(false)
  await page.close()
  await expect.poll(() => next.evaluate(call('isAvailable', sessionId, database))).toBe(true)
  expect(await next.evaluate(call('adoptAndDelete', sessionId, database))).toEqual({ saved: false, indexed: false })
  console.log(JSON.stringify({ start, transaction: await next.evaluate((key) => localStorage.getItem(key), `${sessionId}:transaction`) }))
})

test('a bfcache restore reloads before the next page deletes the world', async ({ page, context }) => {
  const sessionId = `hd-m1-${crypto.randomUUID()}`
  const database = `hd-m1-${sessionId}`
  const cdp = await context.newCDPSession(page)
  await cdp.send('Page.enable')
  const notRestored = new Promise<void>((resolve) => {
    cdp.on('Page.backForwardCacheNotUsed', (event) => {
      console.log('BFCache CDP:', JSON.stringify(event.notRestoredExplanations))
      resolve()
    })
  })
  await page.goto(fixture)
  await page.evaluate(call('begin', sessionId, database))
  await expect.poll(() => page.evaluate((key) => localStorage.getItem(key), `${sessionId}:blocked`)).toBe('true')
  const next = await context.newPage()
  await next.goto(fixture)
  await page.goto(`${fixture}?next=1`)
  const hidden = await next.evaluate((key) => localStorage.getItem(key), `${sessionId}:hide`)
  const available = await next.evaluate(call('isAvailable', sessionId, database))
  await page.goBack()
  const shown = await next.evaluate((key) => localStorage.getItem(key), `${sessionId}:show`)
  if (shown !== 'true') await notRestored
  const reasons = await page.evaluate(() => performance.getEntriesByType('navigation')
    .map((entry) => Reflect.get(entry, 'notRestoredReasons')))
  console.log(JSON.stringify({ hidden, available, reasons }))
  expect(hidden).toBe('true')
  expect(available).toBe(false)
  await expect.poll(() => next.evaluate((key) => localStorage.getItem(key), `${sessionId}:show`)).toBe('true')
  await expect.poll(() => next.evaluate(call('isAvailable', sessionId, database))).toBe(true)
  expect(await next.evaluate(call('adoptAndDelete', sessionId, database))).toEqual({ saved: false, indexed: false })
})

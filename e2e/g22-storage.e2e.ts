import { test } from '@playwright/test'
import { openWorldList } from './helpers/title'

test('G22STORAGE whether a replaced storage estimate stays replaced', async ({ page }) => {
  await page.addInitScript(() => {
    const seen: Array<readonly [string, number, boolean, boolean]> = []
    Reflect.set(window, '__storage', seen)
    const first = navigator.storage
    const replaced = async () => ({ usage: 95_000_000_000, quota: 100_000_000_000 })
    navigator.storage.estimate = replaced
    const look = (name: string) => {
      seen.push([name, Math.round(performance.now()), navigator.storage === first, navigator.storage.estimate === replaced])
    }
    look('same turn')
    queueMicrotask(() => { look('microtask') })
    for (const delay of [0, 50, 500]) setTimeout(() => { look(`${String(delay)} ms`) }, delay)
    document.addEventListener('DOMContentLoaded', () => { look('DOMContentLoaded') })
  })
  await page.goto('/')
  await openWorldList(page)
  await page.waitForTimeout(1_000)
  const result = await page.evaluate(async () => ({
    seen: Reflect.get(window, '__storage') as unknown,
    now: await navigator.storage.estimate(),
    shown: [...document.querySelectorAll('[role="progressbar"]')].map((bar) => bar.getAttribute('aria-valuenow')),
  }))
  console.log(`CAUSE ${test.info().project.name} storage ${JSON.stringify(result)}`)
})

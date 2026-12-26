import { test } from '@playwright/test'
import { escapePointerLock, lockPointer } from '../drivers/input'
import { startGameSession } from '../helpers/session'

test('what the page shows after the pointer is released', async ({ page }) => {
  await startGameSession(page, 'ux-04')
  await page.waitForFunction(() => document.body.dataset['mcComposeBoot'] === 'running')
  await lockPointer(page)
  await page.waitForTimeout(1000)
  const log = page.evaluate(() => new Promise<ReadonlyArray<ReadonlyArray<number | string | null>>>((resolve) => {
    const rows: Array<ReadonlyArray<number | string | null>> = []
    let from = 0
    let left = 60
    const read = (what: string, now: number): void => {
      rows.push([what, Math.round(now - from), document.body.getAttribute('data-frames'), document.body.getAttribute('data-session-paused')])
    }
    new MutationObserver(() => { if (from > 0) read('attribute', performance.now()) })
      .observe(document.body, { attributes: true, attributeFilter: ['data-session-paused'] })
    const step = (now: number): void => {
      read('frame', now)
      left -= 1
      if (left === 0) resolve(rows)
      else requestAnimationFrame(step)
    }
    document.addEventListener('pointerlockchange', () => {
      if (document.pointerLockElement !== null) return
      from = performance.now()
      read('released', from)
      requestAnimationFrame(step)
    }, { once: true })
  }))
  await escapePointerLock(page)
  console.log(`PAUSE ${test.info().project.name} ${JSON.stringify(await log)}`)
})

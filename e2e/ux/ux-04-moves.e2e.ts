import { test } from '@playwright/test'
import { lockPointer, moveLook } from '../drivers/input'
import { pose } from '../drivers/observe'
import { startGameSession } from '../helpers/session'
import { supplyWebKitMovement } from '../helpers/webkit-movement'

for (const supplied of [false, true]) {
  test(`what the first look of ux-04 reports, ${supplied ? 'supplied' : 'as delivered'}`, async ({ page, browserName }) => {
    if (supplied) await supplyWebKitMovement(page, browserName)
    await startGameSession(page, 'ux-04')
    await page.waitForFunction(() => document.body.dataset['mcComposeBoot'] === 'running')
    await lockPointer(page)
    await page.evaluate(() => {
      const seen: Array<ReadonlyArray<number | boolean>> = []
      ;(window as unknown as { __moves: typeof seen }).__moves = seen
      document.addEventListener('mousemove', (event) => { seen.push([event.isTrusted, event.movementX, event.movementY, event.clientX, event.clientY]) }, true)
    })
    const before = await pose(page)
    await moveLook(page, 840, 360)
    await page.waitForTimeout(1000)
    const moves = await page.evaluate(() => (window as unknown as { __moves: ReadonlyArray<unknown> }).__moves)
    console.log(`MOVES ${test.info().project.name} supplied=${String(supplied)} yaw ${String(before.yawRadians)} to ${String((await pose(page)).yawRadians)} ${JSON.stringify(moves)}`)
  })
}

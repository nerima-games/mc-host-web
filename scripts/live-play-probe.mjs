// Diagnostic probe for the published site. Lives on the takeokunn-d2-live-play branch only.
// Plays a new world from an anonymous browser, records what it could observe, and never fails
// the job on a game result: the numbers and screenshots are the report.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
import pixelmatch from 'pixelmatch'
import { PNG } from 'pngjs'

const [url, outDir] = process.argv.slice(2)
if (!url || !outDir) throw new Error('usage: live-play-probe.mjs <url> <outDir>')
mkdirSync(outDir, { recursive: true })

const report = {
  url,
  startedAt: new Date().toISOString(),
  checks: [],
  pauseTrials: [],
  consoleErrors: [],
  pageErrors: [],
}
const check = (name, ok, detail = '') => report.checks.push({ name, ok, detail })
const shot = async (page, name) => {
  const file = join(outDir, `${name}.png`)
  await page.screenshot({ path: file })
  return file
}
const changedPixels = (aPath, bPath) => {
  const a = PNG.sync.read(readFileSync(aPath))
  const b = PNG.sync.read(readFileSync(bPath))
  return pixelmatch(a.data, b.data, null, a.width, a.height, { threshold: 0.1 })
}
const visible = async (locator, timeout) => {
  try {
    await locator.waitFor({ state: 'visible', timeout })
    return true
  } catch {
    return false
  }
}

const browser = await chromium.launch({ headless: true, args: ['--mute-audio'] })
const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
const page = await context.newPage()
page.on('console', (message) => {
  if (message.type() === 'error') report.consoleErrors.push(message.text())
})
page.on('pageerror', (error) => report.pageErrors.push(String(error.message).split('\n')[0]))

const pauseOverlay = page.getByTestId('pause-overlay')
const resumeButton = page.getByTestId('resume-button')
const canvas = page.locator('#game-canvas')

try {
  await page.goto(url)
  await page.getByTestId('title-screen').waitFor({ timeout: 60_000 })
  check('title screen opens anonymously', true)

  const dismiss = page.getByRole('region', { name: 'かんたん操作ガイド' }).getByRole('button', { name: '操作ガイドを閉じる' })
  if (await dismiss.count()) await dismiss.click()

  await page.locator('[data-menu-entry="single-player"]').click()
  await page.locator('[data-menu-action="new-world"]').click()
  await page.locator('[data-mx-ui="menu-world-name"]').fill('Live play check')
  await page.locator('[data-menu-action="confirm"]').click()
  await page.waitForURL(/\?session=/u, { timeout: 60_000 })
  await page.getByTestId('game-shell').waitFor({ timeout: 60_000 })
  const sessionUrl = page.url()
  report.sessionUrl = sessionUrl
  await page.waitForFunction(() => Number(document.body.getAttribute('data-frames')) > 30, null, { timeout: 60_000 })
  check('new world starts and frames advance', true, sessionUrl)

  // Walk: hold W for 1.5 s and compare the frame before and after.
  await canvas.click().catch(() => undefined)
  const walk0 = await shot(page, '03-walk-before')
  await page.keyboard.down('KeyW')
  await page.waitForTimeout(1500)
  await page.keyboard.up('KeyW')
  const walk1 = await shot(page, '04-walk-after')
  const walkPixels = changedPixels(walk0, walk1)
  check('walking changes the view (pixel proxy)', walkPixels > 1000, `changed pixels ${walkPixels}`)

  // Break: hold the left button on the crosshair for 4 s. Which block that is cannot be read
  // from the page here, so this records only whether the view changed.
  const mine0 = await shot(page, '05-mine-before')
  await page.mouse.move(720, 450)
  await page.mouse.down()
  await page.waitForTimeout(4000)
  await page.mouse.up()
  await page.waitForTimeout(500)
  const mine1 = await shot(page, '06-mine-after')
  const minePixels = changedPixels(mine0, mine1)
  check('holding the left button changes the view (block break not read directly)', minePixels > 0, `changed pixels ${minePixels}`)

  // Place: right-click at the crosshair after mining.
  await page.mouse.click(720, 450, { button: 'right' })
  await page.waitForTimeout(500)
  const place1 = await shot(page, '07-place-after')
  const placePixels = changedPixels(mine1, place1)
  check('right-click changes the view (block placement not read directly)', placePixels > 0, `changed pixels ${placePixels}`)

  // Pause: five trials of Escape. If Escape does not open the pause overlay, record that and
  // call document.exitPointerLock(), then record whether the overlay opened.
  for (let trial = 1; trial <= 5; trial += 1) {
    if (await visible(pauseOverlay, 300)) {
      await resumeButton.click()
      await pauseOverlay.waitFor({ state: 'hidden', timeout: 5000 })
    }
    await page.keyboard.press('Escape')
    const lockHeldAfterEscape = await page.evaluate(() => document.pointerLockElement !== null)
    const openedByEscape = await visible(pauseOverlay, 2000)
    let method = 'Escape'
    let opened = openedByEscape
    if (!openedByEscape) {
      await page.evaluate(() => document.exitPointerLock())
      method = 'document.exitPointerLock'
      opened = await visible(pauseOverlay, 2000)
    }
    if (opened) await shot(page, `08-pause-trial-${trial}`)
    report.pauseTrials.push({ trial, lockHeldAfterEscape, openedByEscape, method, opened })
    if (opened) {
      await resumeButton.click()
      await pauseOverlay.waitFor({ state: 'hidden', timeout: 5000 })
    }
  }
  const openedCount = report.pauseTrials.filter((t) => t.opened).length
  check('pause overlay opened in five trials', openedCount === 5, `opened ${openedCount} of 5`)

  // Reopen: load the same session again and compare the first frame with the last frame before.
  const beforeReload = await shot(page, '09-before-reopen')
  await page.goto(sessionUrl)
  await page.getByTestId('game-shell').waitFor({ timeout: 60_000 })
  await page.waitForFunction(() => Number(document.body.getAttribute('data-frames')) > 30, null, { timeout: 60_000 })
  const afterReopen = await shot(page, '10-after-reopen')
  const reopenPixels = changedPixels(beforeReload, afterReopen)
  check('reopened session shows the game shell with advancing frames', true, `changed pixels against the frame before reopen ${reopenPixels}; block persistence not read directly`)
} catch (error) {
  check('probe completed', false, String(error.message).split('\n')[0])
}

report.finishedAt = new Date().toISOString()
writeFileSync(join(outDir, 'results.json'), `${JSON.stringify(report, null, 2)}\n`)
await browser.close()
console.log(JSON.stringify({ checks: report.checks, pauseTrials: report.pauseTrials, pageErrors: report.pageErrors.length, consoleErrors: report.consoleErrors.length }, null, 2))

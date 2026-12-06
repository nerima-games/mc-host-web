import { copyFile, readFile, writeFile } from 'node:fs/promises'

const replaceOnce = (source, search, replacement) => {
  if (source.split(search).length !== 2) throw new Error(`Expected exactly one occurrence: ${search}`)
  return source.replace(search, replacement)
}

await copyFile('e2e/helpers/webgl-counter.js', 'old/e2e/helpers/webgl-counter.js')
await copyFile('e2e/helpers/webgl-frame-window.mjs', 'old/e2e/helpers/webgl-frame-window.mjs')
const testPath = 'old/e2e/smoke.e2e.ts'
let test = await readFile(testPath, 'utf8')
test = replaceOnce(test, "import { expect, test, type ConsoleMessage, type Page } from '@playwright/test'", `import { expect, test, type ConsoleMessage, type Page } from '@playwright/test'
import { installWebGlCounter, frameAt, saveGlTrial } from './helpers/webgl-frame-window.mjs'

let schedTrial: Record<string, unknown> | undefined
test.afterEach(async ({ page }, testInfo) => {
  if (schedTrial === undefined) return
  schedTrial['elapsedMs'] = Date.now() - Number(schedTrial['startTime'])
  await saveGlTrial(testInfo, schedTrial, page)
  schedTrial = undefined
})`)
test = replaceOnce(test, `  test('#12 a sustained session stays healthy: frames advance, no defects, still standing', async ({
    page,
  }) => {`, `  test('#12 a sustained session stays healthy: frames advance, no defects, still standing', async ({
    page,
  }) => {
    schedTrial = { mode: 'O', startTime: Date.now() }
    await installWebGlCounter(page)`)
test = replaceOnce(test, "    const framesAtStart = Number(await page.locator('body').getAttribute('data-frames'))", `    const framesAtStart = schedTrial === undefined ? Number(await page.locator('body').getAttribute('data-frames')) : await frameAt(page, 'start')
    if (schedTrial !== undefined) schedTrial['frameStart'] = framesAtStart`)
test = replaceOnce(test, "    const framesAtEnd = Number(await page.locator('body').getAttribute('data-frames'))", `    const framesAtEnd = schedTrial === undefined ? Number(await page.locator('body').getAttribute('data-frames')) : await frameAt(page, 'end')
    if (schedTrial !== undefined) {
      schedTrial['frameEnd'] = framesAtEnd
      schedTrial['frameDelta'] = framesAtEnd - framesAtStart
    }`)
await writeFile(testPath, test)

const configPath = 'old/playwright.config.ts'
const config = await readFile(configPath, 'utf8')
await writeFile(configPath, replaceOnce(config, 'corepack pnpm build:web && corepack pnpm exec vite preview', 'corepack pnpm exec vite preview'))

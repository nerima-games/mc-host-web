import { readFile, writeFile } from 'node:fs/promises'

const replaceOnce = (source, search, replacement) => {
  if (source.split(search).length !== 2) throw new Error(`Expected exactly one occurrence: ${search}`)
  return source.replace(search, replacement)
}

const testPath = 'old/e2e/smoke.e2e.ts'
let test = await readFile(testPath, 'utf8')
test = replaceOnce(test, "import { expect, test, type ConsoleMessage, type Page } from '@playwright/test'", `import { writeFile } from 'node:fs/promises'
import { expect, test, type ConsoleMessage, type Page } from '@playwright/test'

let oldTrial: Record<string, unknown> | undefined
test.afterEach(async ({}, testInfo) => {
  if (oldTrial === undefined) return
  oldTrial['elapsedMs'] = Date.now() - Number(oldTrial['startTime'])
  await writeFile(process.env['S04_RESULT_PATH']!, JSON.stringify({ status: testInfo.status, result: oldTrial }))
  oldTrial = undefined
})`)
test = replaceOnce(test, `  test('#12 a sustained session stays healthy: frames advance, no defects, still standing', async ({
    page,
  }) => {`, `  test('#12 a sustained session stays healthy: frames advance, no defects, still standing', async ({
    page,
  }) => {
    oldTrial = { mode: 'O', startTime: Date.now() }`)
test = replaceOnce(test, "    const framesAtStart = Number(await page.locator('body').getAttribute('data-frames'))", "    const framesAtStart = Number(await page.locator('body').getAttribute('data-frames'))\n    oldTrial['frameStart'] = framesAtStart")
test = replaceOnce(test, "    const framesAtEnd = Number(await page.locator('body').getAttribute('data-frames'))", "    const framesAtEnd = Number(await page.locator('body').getAttribute('data-frames'))\n    oldTrial['frameEnd'] = framesAtEnd\n    oldTrial['frameDelta'] = framesAtEnd - framesAtStart")
await writeFile(testPath, test)

const configPath = 'old/playwright.config.ts'
const config = await readFile(configPath, 'utf8')
await writeFile(configPath, replaceOnce(config, 'corepack pnpm build:web && corepack pnpm exec vite preview', 'corepack pnpm exec vite preview'))

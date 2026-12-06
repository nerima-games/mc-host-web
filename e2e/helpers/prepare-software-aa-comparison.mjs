import { readFile, writeFile } from 'node:fs/promises'

const replaceOnce = (source, search, replacement) => {
  if (source.split(search).length !== 2) throw new Error(`Expected exactly one occurrence: ${search}`)
  return source.replace(search, replacement)
}

for (const root of ['.', 'baseline']) {
  const testPath = `${root}/e2e/smoke.e2e.ts`
  let test = await readFile(testPath, 'utf8')
  test = replaceOnce(test, "import { expect, test, type ConsoleMessage, type Page } from '@playwright/test'", `import { writeFile } from 'node:fs/promises'
import { expect, test, type ConsoleMessage, type Page } from '@playwright/test'

let aaTrial: Record<string, unknown> | undefined
test.afterEach(async ({}, testInfo) => {
  if (aaTrial === undefined) return
  await writeFile(process.env['S04_RESULT_PATH']!, JSON.stringify({ status: testInfo.status, result: aaTrial }))
  aaTrial = undefined
})`)
  test = replaceOnce(test, `  test('#12 a sustained session stays healthy: frames advance, no defects, still standing', async ({
    page,
  }) => {`, `  test('#12 a sustained session stays healthy: frames advance, no defects, still standing', async ({
    page,
  }) => {
    aaTrial = { mode: process.env['S04_MODE'] }`)
  test = replaceOnce(test, "    const framesAtStart = Number(await page.locator('body').getAttribute('data-frames'))", "    const framesAtStart = Number(await page.locator('body').getAttribute('data-frames'))\n    aaTrial['frameStart'] = framesAtStart")
  test = replaceOnce(test, "    const framesAtEnd = Number(await page.locator('body').getAttribute('data-frames'))", "    const framesAtEnd = Number(await page.locator('body').getAttribute('data-frames'))\n    aaTrial['frameEnd'] = framesAtEnd\n    aaTrial['frameDelta'] = framesAtEnd - framesAtStart")
  await writeFile(testPath, test)
  const configPath = `${root}/playwright.config.ts`
  const config = await readFile(configPath, 'utf8')
  await writeFile(configPath, replaceOnce(config, 'corepack pnpm build:web && corepack pnpm exec vite preview', 'corepack pnpm exec vite preview'))
}

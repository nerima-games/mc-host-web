import { copyFile, readFile, writeFile } from 'node:fs/promises'

const replaceOnce = (source, search, replacement) => {
  if (source.split(search).length !== 2) throw new Error(`Expected exactly one occurrence: ${search}`)
  return source.replace(search, replacement)
}
const change = async (path, search, replacement) => {
  const text = await readFile(path, 'utf8')
  await writeFile(path, replaceOnce(text, search, replacement))
}

for (const root of ['.', 'probe-free']) {
  if (root !== '.') {
    for (const file of ['webgl-counter.js', 'webgl-frame-window.mjs']) {
      await copyFile(`e2e/helpers/${file}`, `${root}/e2e/helpers/${file}`)
    }
  }
  const testPath = `${root}/e2e/smoke.e2e.ts`
  await change(testPath, "import { expect, test, type ConsoleMessage, type Page } from '@playwright/test'", `import { expect, test, type ConsoleMessage, type Page } from '@playwright/test'
import { frameAt, installWebGlCounter, saveGlTrial } from './helpers/webgl-frame-window.mjs'

let aaTrial: Record<string, unknown> | undefined
test.afterEach(async ({ page }, testInfo) => {
  if (aaTrial !== undefined) await saveGlTrial(testInfo, aaTrial, page)
  aaTrial = undefined
})`)
  await change(testPath, `  test('#12 a sustained session stays healthy: frames advance, no defects, still standing', async ({
    page,
  }) => {`, `  test('#12 a sustained session stays healthy: frames advance, no defects, still standing', async ({
    page,
  }) => {
    aaTrial = { mode: process.env['S04_MODE'] }
    await installWebGlCounter(page)`)
  await change(testPath, "    const framesAtStart = Number(await page.locator('body').getAttribute('data-frames'))", "    const framesAtStart = await frameAt(page, 'start')")
  await change(testPath, "    const framesAtEnd = Number(await page.locator('body').getAttribute('data-frames'))", "    const framesAtEnd = await frameAt(page, 'end')")
  await change(`${root}/playwright.config.ts`, 'corepack pnpm build:web && corepack pnpm exec vite preview', 'corepack pnpm exec vite preview')
}

for (const root of ['.', 'probe-free']) {
  await change(`${root}/apps/web/webgl-context.ts`, '  const context = softwareRenderer', '  ;(globalThis as typeof globalThis & { __s04SoftwareRenderer?: boolean }).__s04SoftwareRenderer = softwareRenderer\n  const context = softwareRenderer')
}
const fpPath = 'probe-free/apps/web/webgl-context.ts'
const fpSource = await readFile(fpPath, 'utf8')
const start = fpSource.indexOf("  const probeCanvas = canvas.ownerDocument.createElement('canvas')")
const end = fpSource.indexOf('  ;(globalThis as typeof globalThis', start)
if (start < 0 || end < 0) throw new Error('Probe block not found')
await writeFile(fpPath, `${fpSource.slice(0, start)}  const softwareRenderer = true\n${fpSource.slice(end)}`)

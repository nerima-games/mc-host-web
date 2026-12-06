import { copyFile, readFile, rename, writeFile } from 'node:fs/promises'

const replaceOnce = (source, search, replacement) => {
  if (source.split(search).length !== 2) throw new Error(`Expected exactly one occurrence: ${search}`)
  return source.replace(search, replacement)
}
const change = async (path, search, replacement) => {
  const text = await readFile(path, 'utf8')
  await writeFile(path, replaceOnce(text, search, replacement))
}

for (const root of ['.', 'baseline', 'force', 'cutout']) {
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

await change('apps/web/webgl-context.ts', '  const context = softwareRenderer', '  ;(globalThis as typeof globalThis & { __s04SoftwareRenderer?: boolean }).__s04SoftwareRenderer = softwareRenderer\n  const context = softwareRenderer')
for (const root of ['force', 'cutout']) {
  await change(`${root}/apps/web/platform-adapters.ts`, "canvas.getContext('webgl2') ?? canvas.getContext('webgl')", "canvas.getContext('webgl2', { antialias: false }) ?? canvas.getContext('webgl', { antialias: false })")
}
const meshFile = 'cutout/node_modules/@nerima-games/mc-render/dist/application/world-renderer.js'
await copyFile(meshFile, `${meshFile}.scratch`)
await rename(`${meshFile}.scratch`, meshFile)
await change(meshFile, 'mesh.visible = visible;', 'mesh.visible = visible && mesh.material !== materials.cutout;')

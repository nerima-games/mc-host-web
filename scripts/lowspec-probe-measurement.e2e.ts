import { writeFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { startGameSession } from './helpers/session'
import { titleSettingsButton } from './helpers/title'

test('profile distance 8', async ({ page }) => {
  test.setTimeout(900_000)
  await page.addInitScript(() => {
    const state = {
      events: [] as Array<{ name: string; start: number; duration: number; frame: string | null }>,
      milestone: null as null | { millis: number; frames: string | null },
      renderedMilestone: null as null | { millis: number; frames: string },
    }
    Object.assign(window, { __lowspecProbe: state })
    const original = performance.measure.bind(performance)
    performance.measure = ((name: string, options?: PerformanceMeasureOptions | string, end?: string) => {
      const entry = original(name, options, end)
      if (name.startsWith('probe:') || name.startsWith('render:')) {
        state.events.push({ name, start: entry.startTime, duration: entry.duration, frame: document.body?.getAttribute('data-frames') ?? null })
      }
      return entry
    }) as typeof performance.measure
    new MutationObserver(() => {
      if (document.querySelector('#game-canvas')?.getAttribute('data-chunks-meshed') === '289') {
        const frames = document.body?.getAttribute('data-frames') ?? null
        if (state.milestone === null) state.milestone = { millis: performance.now(), frames }
        if (state.renderedMilestone === null && frames !== null) state.renderedMilestone = { millis: performance.now(), frames }
      }
    }).observe(document, { subtree: true, attributes: true, childList: true })
  })
  await page.goto('/')
  await titleSettingsButton(page).click()
  await page.locator('[data-render-distance]').fill('8')
  await expect(page.locator('body')).toHaveAttribute('data-player-settings-persistence', 'saved')
  await startGameSession(page, 'ledger-rd8')
  try {
    await page.waitForFunction(() => (window as any).__lowspecProbe?.renderedMilestone != null, null, { timeout: 600_000 })
    await page.waitForFunction(() => {
      const state = (window as any).__lowspecProbe
      const meshes = state.events.filter((event: { name: string }) => event.name.startsWith('probe:mesh:'))
      const coordinates = new Set(meshes.map((event: { name: string }) => event.name.split(':')[2]))
      const last = meshes.at(-1)
      return coordinates.size >= 289 && last !== undefined && performance.now() - last.start - last.duration > 10_000
    }, null, { timeout: 240_000 })
  } finally {
    const result = await page.evaluate(() => (window as any).__lowspecProbe)
    await writeFile('lowspec-probe-result.json', JSON.stringify(result, null, 2))
  }
})

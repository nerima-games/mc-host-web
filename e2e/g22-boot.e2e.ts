import { test } from '@playwright/test'
import { startGameSession } from './helpers/session'

test('G22BOOT where the time to a running session goes', async ({ page }) => {
  test.setTimeout(3 * 60_000)
  await page.addInitScript(() => {
    const marks: Array<readonly [string, number]> = []
    const costs: Record<string, [calls: number, ms: number]> = {}
    Reflect.set(window, '__boot', { marks, costs })
    const seen = new Set<string>()
    new MutationObserver((records) => {
      for (const { attributeName, target } of records) {
        if (attributeName === null || !(target instanceof HTMLElement)) continue
        const place = target === document.body ? 'body' : target.closest('#loading-root') === null ? null : target.dataset['testid'] ?? target.dataset['mxUi'] ?? 'loading'
        if (place === null) continue
        const value = target.getAttribute(attributeName) ?? ''
        const name = `${place} ${value.length > 24 ? attributeName : `${attributeName}=${value}`}`
        if (seen.has(name) || seen.size > 400) continue
        seen.add(name)
        marks.push([name, Math.round(performance.now())])
      }
    }).observe(document, { attributes: true, subtree: true })
    const timed = (owner: object, method: string): void => {
      const original = Reflect.get(owner, method) as (...input: unknown[]) => unknown
      Reflect.set(owner, method, function (this: unknown, ...input: unknown[]) {
        const start = performance.now()
        try { return Reflect.apply(original, this, input) } finally {
          const cost = costs[method] ??= [0, 0]
          cost[0] += 1
          cost[1] += performance.now() - start
        }
      })
    }
    for (const method of ['compileShader', 'linkProgram', 'getProgramParameter', 'getShaderParameter', 'getProgramInfoLog', 'getUniformLocation', 'getActiveUniform', 'texImage2D', 'texSubImage2D', 'texStorage2D', 'bufferData', 'drawElements', 'drawArrays', 'drawElementsInstanced', 'readPixels', 'getError', 'finish', 'clientWaitSync', 'getParameter', 'getExtension', 'checkFramebufferStatus']) {
      timed(WebGL2RenderingContext.prototype, method)
    }
    timed(HTMLCanvasElement.prototype, 'getContext')
  })
  await startGameSession(page, `boot-${crypto.randomUUID()}`)
  await page.waitForFunction(() => document.body.dataset['mcComposeBoot'] === 'running', undefined, { timeout: 120_000 })
  const result = await page.evaluate(() => {
    const { marks, costs } = Reflect.get(window, '__boot') as { marks: Array<readonly [string, number]>; costs: Record<string, [number, number]> }
    const [navigation] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[]
    return {
      load: Math.round(navigation?.loadEventEnd ?? 0),
      resources: performance.getEntriesByType('resource').map((entry) => [entry.name.split('/').at(-1)?.slice(0, 30), Math.round(entry.startTime), Math.round(entry.duration)] as const)
        .sort((one, other) => other[2] - one[2]).slice(0, 5),
      marks: marks.slice(0, 90),
      gl: Object.fromEntries(Object.entries(costs).filter(([, [, ms]]) => ms >= 5).map(([name, [calls, ms]]) => [name, [calls, Math.round(ms)]])),
    }
  })
  console.log(`CAUSE ${test.info().project.name} boot ${JSON.stringify(result)}`)
})

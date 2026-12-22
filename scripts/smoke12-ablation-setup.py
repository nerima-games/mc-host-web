from pathlib import Path

host = Path('apps/web/entrypoints/host-frame.ts')
source = host.read_text()
needle = 'Effect.forEach(stages, (stage) => stage.run(deltaSecs), { discard: true })'
replacement = '''Effect.forEach(stages, (stage) => Effect.suspend(() => {
    const state = (globalThis as any).__smoke12Ablation
    if (state) {
      state.calls[stage.id] = (state.calls[stage.id] ?? 0) + 1
      if ((state.mode === 'no-draw' && (stage.id === 'render:draw' || stage.id === 'render:post-fx')) ||
          (state.mode === 'no-physics' && stage.id === 'sim:physics')) {
        state.skipped[stage.id] = (state.skipped[stage.id] ?? 0) + 1
        return Effect.void
      }
    }
    return stage.run(deltaSecs)
  }), { discard: true })'''
assert source.count(needle) == 1
host.write_text(source.replace(needle, replacement))

spec = Path('e2e/smoke.e2e.ts').read_text()
start = "    const framesAtStart = Number(await page.locator('body').getAttribute('data-frames'))"
end = "    const framesAtEnd = Number(await page.locator('body').getAttribute('data-frames'))"
assert spec.count(start) == 1 and spec.count(end) == 1
spec = spec.replace(start, '''    const diagnosticMode = process.env['SMOKE_ABLATION'] ?? 'baseline'
    const browser = page.context().browser()
    if (!browser) throw new Error('browser missing')
    if (diagnosticMode === 'small') {
      await page.evaluate(() => globalThis.dispatchEvent(new Event('resize')))
      await page.waitForTimeout(500)
    }
    if (process.env['SMOKE_TRACE'] === '1') await browser.startTracing(page, { path: process.env['SMOKE_TRACE_PATH'], categories: ['toplevel', 'gpu'] })
    const before = await page.evaluate((mode) => {
      const canvas = document.querySelector('canvas')!
      const gl = canvas.getContext('webgl2')
      const ext = gl?.getExtension('WEBGL_debug_renderer_info')
      ;(globalThis as any).__smoke12Ablation = { mode, calls: {}, skipped: {} }
      return { width: canvas.width, height: canvas.height, devicePixelRatio, renderer: gl && ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null }
    }, diagnosticMode)
    const loadStart = (await import('node:os')).loadavg()
    const started = Date.now()
''' + start)
spec = spec.replace(end, end + '''
    const elapsedMs = Date.now() - started
    const loadEnd = (await import('node:os')).loadavg()
    const state = await page.evaluate(() => ({ ...(globalThis as any).__smoke12Ablation, width: document.querySelector('canvas')!.width, height: document.querySelector('canvas')!.height }))
    if (process.env['SMOKE_TRACE'] === '1') await browser.stopTracing()
    await import('node:fs/promises').then(({ writeFile }) => writeFile(`${process.env['SMOKE_ABLATION_OUTPUT']}-${test.info().retry}.json`, JSON.stringify({ mode: diagnosticMode, framesAtStart, framesAtEnd, elapsedMs, loadStart, loadEnd, before, state })))
''')
Path('e2e/smoke-ablation.e2e.ts').write_text(spec)

from pathlib import Path

host = Path('apps/web/entrypoints/host-frame.ts')
source = host.read_text()
needle = 'Effect.forEach(stages, (stage) => stage.run(deltaSecs), { discard: true })'
replacement = '''Effect.forEach(stages, (stage) => Effect.suspend(() => {
    const state = (globalThis as any).__smoke12Ablation
    if (state) {
      state.calls[stage.id] = (state.calls[stage.id] ?? 0) + 1
      if ((state.mode === 'no-post-fx' && stage.id === 'render:post-fx') ||
          (state.mode === 'no-scene-draw' && stage.id === 'render:draw')) {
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
setup = "    await startGameSession(page)\n    await settleOnSmokeTerrain(page)\n\n" + start
assert spec.count(setup) == 1
spec = spec.replace(setup, "    await page.addInitScript({ path: 'scripts/smoke12-webgl-counters.js' })\n" + setup)
spec = spec.replace(start, '''    const diagnosticMode = process.env['SMOKE_ABLATION'] ?? 'baseline'
    const browser = page.context().browser()
    if (!browser) throw new Error('browser missing')
    if (process.env['SMOKE_TRACE'] === '1') await browser.startTracing(page, { path: process.env['SMOKE_TRACE_PATH'], categories: ['toplevel', 'gpu'] })
    const before = await page.evaluate((mode) => {
      const canvas = document.querySelector('canvas')!
      const gl = canvas.getContext('webgl2')
      if (mode === 'small' && gl) {
        canvas.width = Math.floor(canvas.width / 2)
        canvas.height = Math.floor(canvas.height / 2)
        gl.viewport(0, 0, canvas.width, canvas.height)
      }
      const ext = gl?.getExtension('WEBGL_debug_renderer_info')
      ;(globalThis as any).__smoke12Ablation = { mode, calls: {}, skipped: {} }
      ;(globalThis as any).__smoke12GlCounters.start()
      return { width: canvas.width, height: canvas.height, bufferWidth: gl?.drawingBufferWidth, bufferHeight: gl?.drawingBufferHeight, devicePixelRatio, renderer: gl && ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : null }
    }, diagnosticMode)
    const loadStart = (await import('node:os')).loadavg()
    const started = Date.now()
''' + start)
spec = spec.replace(end, end + '''
    const elapsedMs = Date.now() - started
    const loadEnd = (await import('node:os')).loadavg()
    const state = await page.evaluate(() => { const canvas = document.querySelector('canvas')!; const gl = canvas.getContext('webgl2'); return { ...(globalThis as any).__smoke12Ablation, width: canvas.width, height: canvas.height, bufferWidth: gl?.drawingBufferWidth, bufferHeight: gl?.drawingBufferHeight, viewport: gl ? Array.from(gl.getParameter(gl.VIEWPORT)) : null, glCounters: (globalThis as any).__smoke12GlCounters.snapshot() } })
    await import('node:fs/promises').then(({ writeFile }) => writeFile(`${process.env['SMOKE_ABLATION_OUTPUT']}-${test.info().retry}.json`, JSON.stringify({ mode: diagnosticMode, framesAtStart, framesAtEnd, elapsedMs, loadStart, loadEnd, before, state })))
''')
walk = "    await page.keyboard.up('KeyW')\n    await page.keyboard.down('KeyD')"
assert spec.count(walk) == 1
spec = spec.replace(walk, "    await page.keyboard.up('KeyW')\n    if (process.env['SMOKE_TRACE'] === '1') await browser.stopTracing()\n    await page.keyboard.down('KeyD')")
Path('e2e/smoke-ablation.e2e.ts').write_text(spec)

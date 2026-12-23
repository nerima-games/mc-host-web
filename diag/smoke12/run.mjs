import { execFileSync, spawn } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { chromium } from '@playwright/test'

// Each build is served from its own checkout so that commits can be compared inside one job.
const BUILDS = JSON.parse(process.env['DIAG_BUILDS'] ?? '{"head":"."}')
const PORTS = Object.fromEntries(Object.keys(BUILDS).map((name, index) => [name, 5199 + index]))
const OUT = process.argv[2] ?? 'diag-out'
const REPS = Number(process.argv[3] ?? 5)
const BUDGET_MS = Number(process.argv[4] ?? 20) * 60_000
const ONLY = process.argv[5]?.split(',')
const ARMS = (ONLY ?? ['deny', 'denynoaa', 'denyfix', 'denybefore150', 'deny2', 'denyfixnoaa', 'denynosave', 'denyprof']).filter((arm) => buildOf(arm) in BUILDS)
const TWICE = new Set(['denyprof', 'frozen', 'hud', 'blank', 'trace'])
function buildOf(arm) { return arm.includes('fix') ? 'fix' : arm.includes('before150') ? 'before150' : 'head' }
mkdirSync(OUT, { recursive: true })

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms) })
const text = (path) => { try { return readFileSync(path, 'utf8') } catch { return '' } }

const threads = () => {
  const out = {}
  if (process.platform !== 'linux') return out
  for (const pid of readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
    const cmd = text(`/proc/${pid}/cmdline`)
    if (!/headless_shell|chrome/.test(cmd)) continue
    const kind = /--type=([\w-]+)/.exec(cmd)?.[1] ?? 'browser'
    let tids = []
    try { tids = readdirSync(`/proc/${pid}/task`) } catch { continue }
    for (const tid of tids) {
      const [run, wait] = text(`/proc/${pid}/task/${tid}/schedstat`).split(' ').map(Number)
      if (Number.isFinite(run)) out[`${pid}/${tid}`] = { kind, comm: text(`/proc/${pid}/task/${tid}/comm`).trim(), run, wait }
    }
  }
  return out
}
const cpu = () => text('/proc/stat').split('\n')[0].split(/\s+/).slice(1).map(Number)
const usage = (a, b) => {
  const sum = {}
  for (const [id, end] of Object.entries(b)) {
    const start = a[id] ?? { run: 0, wait: 0 }
    const key = `${end.kind}:${end.comm.replace(/\d+$/, '')}`
    sum[key] ??= { runMs: 0, waitMs: 0, n: 0 }
    sum[key].runMs += (end.run - start.run) / 1e6
    sum[key].waitMs += (end.wait - start.wait) / 1e6
    sum[key].n += 1
  }
  return Object.fromEntries(Object.entries(sum).filter(([, v]) => v.runMs > 50).sort((x, y) => y[1].runMs - x[1].runMs).slice(0, 14)
    .map(([k, v]) => [k, { runMs: Math.round(v.runMs), waitMs: Math.round(v.waitMs), n: v.n }]))
}

const instrument = (arm) => {
  const log = { raf: [], gl: {} }
  window.__diag = log
  const raf = window.requestAnimationFrame.bind(window)
  if (arm === 'noyield') {
    // effect picks globalThis.setImmediate when it exists; a microtask keeps a fiber inside its own task.
    window.setImmediate = (callback) => { const task = { on: true }; queueMicrotask(() => { if (task.on) callback() }); return task }
    window.clearImmediate = (task) => { task.on = false }
  }
  window.requestAnimationFrame = (callback) => raf((time) => {
    if (window.__freeze) return
    const start = performance.now()
    try { callback(time) } finally { log.raf.push([Math.round(start * 10) / 10, Math.round((performance.now() - start) * 10) / 10]) }
  })
  log.moves = 0
  document.addEventListener('mousemove', () => { log.moves += 1 }, { capture: true, passive: true })
  if (arm.includes('nosave')) {
    const every = window.setInterval.bind(window)
    window.setInterval = (callback, delay, ...rest) => delay === 5000 ? 0 : every(callback, delay, ...rest)
  }
  if (arm.startsWith('deny')) {
    Element.prototype.requestPointerLock = function () {
      queueMicrotask(() => document.dispatchEvent(new Event('pointerlockerror')))
      return Promise.reject(new DOMException('denied by the diagnostic', 'WrongDocumentError'))
    }
  }
  if (arm.endsWith('noaa')) {
    const get = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (kind, attributes) {
      return get.call(this, kind, /^webgl/.test(kind) ? { ...attributes, antialias: false } : attributes)
    }
  }
  const proto = WebGL2RenderingContext.prototype
  if (arm === 'nodraw') {
    for (const name of ['drawArrays', 'drawElements', 'drawArraysInstanced', 'drawElementsInstanced', 'drawRangeElements']) proto[name] = () => undefined
  }
  if (arm === 'prof') {
    for (const name of Object.getOwnPropertyNames(proto)) {
      const descriptor = Object.getOwnPropertyDescriptor(proto, name)
      if (typeof descriptor?.value !== 'function' || name === 'constructor') continue
      const original = descriptor.value
      proto[name] = function (...args) {
        const start = performance.now()
        try { return original.apply(this, args) } finally {
          const entry = log.gl[name] ??= [0, 0]
          entry[0] += 1
          entry[1] += performance.now() - start
        }
      }
    }
  }
}

const trial = async (arm, rep) => {
  const browser = await chromium.launch({ ...(arm.startsWith('chan') ? { channel: 'chromium' } : {}), args: [
    '--mute-audio', '--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl', '--enable-webgl2', '--ignore-gpu-blocklist',
    '--enable-unsafe-swiftshader', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding'] })
  try {
    const PORT = PORTS[buildOf(arm)]
    const prof = arm.includes('prof')
    const page = await browser.newPage({ viewport: arm === 'small' ? { width: 320, height: 180 } : { width: 1280, height: 720 } })
    const errors = []
    page.on('pageerror', (error) => errors.push(String(error)))
    await page.addInitScript(instrument, arm)
    const t0 = Date.now()
    await page.goto(`http://127.0.0.1:${PORT}/?session=e2e&create=1&name=e2e&mode=survival`)
    if (arm === 'blank') {
      await page.goto(`http://127.0.0.1:${PORT}/404.html`)
      await page.evaluate(() => {
        document.body.innerHTML = '<canvas id="game-canvas" width="1280" height="720" style="position:fixed;inset:0" data-player-feet="0"></canvas>'
        const gl = document.querySelector('#game-canvas').getContext('webgl2')
        let frames = 0
        const draw = () => { frames += 1; gl.clearColor(frames % 2, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); document.body.setAttribute('data-frames', String(frames)); requestAnimationFrame(draw) }
        requestAnimationFrame(draw)
      })
      await sleep(1000)
    } else {
    await page.waitForFunction(() => typeof window.__NERIMA_GAMES_QA__?.dispatch === 'function', undefined, { timeout: 30_000 })
    await page.evaluate(() => window.__NERIMA_GAMES_QA__.dispatch('gameplay', 'seedSmokeGroundingEncounter', null))
    await page.waitForFunction(() => document.querySelector('#game-canvas')?.getAttribute('data-player-grounded') === 'true', undefined, { timeout: 45_000, polling: 50 })
    }
    if (arm === 'hud') await page.addStyleTag({ content: 'body *:not(:has(#game-canvas)):not(#game-canvas){display:none!important}' })
    if (arm === 'frozen') { await page.evaluate(() => { window.__freeze = true }); await sleep(1500) }
    if (arm === 'trace') await browser.startTracing(page, { path: `${OUT}/trace-${rep}.json`, categories: ['toplevel', 'cc', 'viz', 'gpu', 'blink', 'mojom', 'ipc', 'input', 'scheduler', '__metadata'] })
    const cdp = prof ? await page.context().newCDPSession(page) : undefined
    const read = () => page.evaluate(() => ({ frames: Number(document.body.getAttribute('data-frames')), now: performance.now(), gl: structuredClone(window.__diag.gl), feet: document.querySelector('#game-canvas').getAttribute('data-player-feet') }))
    if (cdp !== undefined) {
      await cdp.send('Profiler.enable')
      await cdp.send('Profiler.setSamplingInterval', { interval: 1000 })
      await cdp.send('Profiler.start')
    }
    const before = await read()
    const th0 = threads(); const cpu0 = cpu(); const w0 = Date.now()
    await page.locator('#game-canvas').click()
    for (const [key, ms] of [['KeyW', 2000], ['KeyD', 1500], ['KeyS', 2000]]) {
      if (arm !== 'idle') await page.keyboard.down(key)
      await page.waitForTimeout(ms)
      if (arm !== 'idle') await page.keyboard.up(key)
    }
    const after = await read()
    const th1 = threads(); const cpu1 = cpu(); const w1 = Date.now()
    if (arm === 'trace') await browser.stopTracing()
    if (cdp !== undefined) {
      const { profile } = await cdp.send('Profiler.stop')
      writeFileSync(`${OUT}/${arm}-${rep}.cpuprofile`, JSON.stringify(profile))
    }
    const raf = await page.evaluate(() => window.__diag.raf)
    const lock = await page.evaluate(() => ({ held: document.pointerLockElement !== null, attr: document.querySelector('#game-canvas').getAttribute('data-pointer-lock'), moves: window.__diag.moves }))
    const aa = await page.evaluate(() => document.querySelector('#game-canvas').getContext('webgl2')?.getContextAttributes()?.antialias)
    const row = { arm, rep, aa, lock, version: browser.version(), startFrame: before.frames, df: after.frames - before.frames, winMs: Math.round(after.now - before.now), preMs: w0 - t0,
      feet: [before.feet, after.feet], from: before.now, to: after.now, wallMs: w1 - w0, cpu: cpu1.map((v, i) => v - cpu0[i]), threads: usage(th0, th1), raf, errors,
      gl: prof ? Object.fromEntries(Object.entries(after.gl).map(([k, v]) => [k, [v[0] - (before.gl[k]?.[0] ?? 0), Math.round(v[1] - (before.gl[k]?.[1] ?? 0))]]).sort((x, y) => y[1][1] - x[1][1]).slice(0, 15)) : undefined }
    return row
  } finally { await browser.close() }
}

const servers = Object.entries(BUILDS).map(([name, cwd]) => spawn('node_modules/.bin/vite', ['preview', '--host', '127.0.0.1', '--port', String(PORTS[name]), '--strictPort'], { cwd, stdio: 'ignore' }))
const started = Date.now()
const rows = []
try {
  for (const port of Object.values(PORTS)) for (let i = 0; i < 60; i += 1) { try { if ((await fetch(`http://127.0.0.1:${port}/`)).ok) break } catch { await sleep(500) } }
  try { console.log(execFileSync('lscpu', { encoding: 'utf8' }).split('\n').filter((l) => /Model name|^CPU\(s\)|Thread|MHz|Hypervisor|L3/.test(l)).join('\n')) } catch { console.log('lscpu unavailable') }
  outer: for (let rep = 0; rep < REPS; rep += 1) {
    for (let i = 0; i < ARMS.length; i += 1) {
      if (Date.now() - started > BUDGET_MS) { console.log('time budget reached'); break outer }
      const arm = ARMS[(i + rep * 3) % ARMS.length]
      if (TWICE.has(arm) && rep > 1) continue
      try {
        const row = await trial(arm, rep)
        rows.push(row)
        const main = row.threads['renderer:chrome-headless'] ?? {}
        console.log(`ROW ${arm} rep=${rep} df=${row.df} win=${row.winMs} fps=${(row.df / row.winMs * 1000).toFixed(2)} pre=${row.preMs} aa=${row.aa} held=${row.lock.held} moves=${row.lock.moves} mainRun=${main.runMs} mainWait=${main.waitMs} comp=${row.threads['renderer:Compositor']?.runMs} browser=${row.threads['browser:chrome-headless']?.runMs} err=${row.errors.length}`)
      } catch (error) { console.log(`FAIL ${arm} rep=${rep} ${String(error).slice(0, 300)}`); rows.push({ arm, rep, failed: String(error) }) }
    }
  }
} finally {
  for (const server of servers) server.kill()
  writeFileSync(`${OUT}/rows.json`, JSON.stringify(rows))
}

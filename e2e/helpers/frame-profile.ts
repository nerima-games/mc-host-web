import { test, type CDPSession, type Page, type TestInfo } from '@playwright/test'
import { existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

type TraceEvent = { name?: string; cat?: string; ph?: string; ts?: number; dur?: number; pid?: number; tid?: number }
let trace: { session: CDPSession; events: TraceEvent[]; dropped: number; failures: string[]; sync: unknown[]; pending: Promise<void>[] } | undefined

const clockSync = async (page: Page, session: CDPSession): Promise<unknown> => {
  const before = Number(process.hrtime.bigint()) / 1e6
  const metrics = await session.send('Performance.getMetrics')
  const browser = await page.evaluate(() => performance.now())
  const after = Number(process.hrtime.bigint()) / 1e6
  return { before, after, browser, cdpTimestamp: metrics.metrics.find((m) => m.name === 'Timestamp')?.value }
}

const startTrace = async (page: Page): Promise<void> => {
  try {
    const session = await page.context().newCDPSession(page)
    const state = { session, events: [] as TraceEvent[], dropped: 0, failures: [] as string[], sync: [] as unknown[], pending: [] as Promise<void>[] }
    trace = state
    await session.send('Performance.enable')
    page.on('domcontentloaded', () => {
      state.pending.push(clockSync(page, session).then((value) => { state.sync.push(value) }).catch((error: unknown) => { state.failures.push(String(error)) }))
    })
    session.on('Tracing.dataCollected', ({ value }) => {
      for (const event of value as TraceEvent[]) {
        if (!/gc|garbage/i.test(`${event.name ?? ''} ${event.cat ?? ''}`)) continue
        if (state.events.length < 20000) state.events.push(event)
        else state.dropped += 1
      }
    })
    await session.send('Tracing.start', { categories: 'v8,disabled-by-default-v8.gc', options: 'record-until-full' })
  } catch (error) { console.log(`TRACE_ERROR ${String(error)}`); trace = undefined }
}

const endTrace = async (page: Page, testInfo: TestInfo): Promise<void> => {
  const state = trace
  trace = undefined
  if (state === undefined) { console.log(`TRACE_PROFILE ${JSON.stringify({ repeat: testInfo.repeatEachIndex, missing: true })}`); return }
  await Promise.all(state.pending)
  try { state.sync.push(await clockSync(page, state.session)) } catch (error) { state.failures.push(String(error)) }
  let dataLoss: boolean | undefined
  try {
    const finished = new Promise<void>((resolve) => state.session.once('Tracing.tracingComplete', (event) => { dataLoss = event.dataLossOccurred; resolve() }))
    await state.session.send('Tracing.end')
    await finished
  } catch (error) { state.failures.push(String(error)) }
  const result = { repeat: testInfo.repeatEachIndex, events: state.events, dropped: state.dropped, dataLoss, failures: state.failures, sync: state.sync }
  console.log(`TRACE_PROFILE ${JSON.stringify(result)}`)
  await testInfo.attach('gc-trace.json', { body: Buffer.from(JSON.stringify(result)), contentType: 'application/json' })
  await state.session.detach().catch(() => {})
}

export const attachFrameProfile = async (page: Page, testInfo: TestInfo): Promise<void> => {
  const capture = await page.evaluate(() => ({ frames: window.__mcFrameProfile ?? [], error: null as string | null }))
    .catch((error: unknown) => ({ frames: [], error: String(error) }))
  const frames = capture.frames
  const measured = frames.filter((frame) => frame.measurement)
  const durations = measured.map((frame) => frame.interval).filter((value) => value > 0).sort((a, b) => a - b)
  const percentile = (fraction: number): number | null => durations[Math.min(durations.length - 1, Math.floor(durations.length * fraction))] ?? null
  const totals = { input: 0, movement: 0, postFrame: 0, gameplay: 0, stream: 0, stages: 0, presentation: 0, other: 0 }
  const ticks: Record<string, number> = {}
  const stageTotals: Record<string, number> = {}
  for (const frame of measured) {
    ticks[String(frame.ticks)] = (ticks[String(frame.ticks)] ?? 0) + 1
    for (const [stage, ms] of Object.entries(frame.stageTimes)) stageTotals[stage] = (stageTotals[stage] ?? 0) + ms
    totals.input += frame.phases.input
    totals.movement += frame.phases.movement
    totals.postFrame += frame.phases.postFrame
    totals.gameplay += frame.phases.gameplay - frame.phases.stream
    totals.stream += frame.phases.stream
    totals.stages += frame.phases.stages
    totals.presentation += frame.phases.presentation
    totals.other += Math.max(0, frame.duration - frame.phases.input - frame.phases.movement - frame.phases.postFrame - frame.phases.gameplay - frame.phases.stages - frame.phases.presentation)
  }
  const total = Object.values(totals).reduce((sum, value) => sum + value, 0)
  const summary = { test: testInfo.title, repeat: testInfo.repeatEachIndex, status: testInfo.status, count: measured.length, stageTotals,
    p50: percentile(0.5), p90: percentile(0.9), max: durations.at(-1) ?? null, ticks,
    overloaded: measured.filter((frame) => frame.overloaded).length, paused: measured.filter((frame) => frame.paused).length,
    percentages: Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, total === 0 ? 0 : 100 * value / total])),
    timeline: testInfo.title.includes('#12') ? frames.map(({ start, interval, ticks, chunksLoaded, measurement, phases }) => ({ start, interval, ticks, chunksLoaded, measurement, stream: phases.stream })) : undefined }
  console.log(`FRAME_PROFILE ${JSON.stringify(summary)}`)
  console.log(`TICK_PROFILE ${JSON.stringify({ repeat: testInfo.repeatEachIndex, captureError: capture.error, droppedFrames: await page.evaluate(() => window.__mcProfileDroppedFrames ?? 0).catch(() => null), frames: frames.map(({ id, start, duration, interval, ticks, overloaded, measurement, tickRecords }) => ({ id, start, duration, interval, ticks, overloaded, measurement, tickRecords })) })}`)
  frames.forEach((frame, index) => {
    if (frame.duration > 500) console.log(`SLOW_FRAME ${JSON.stringify({ test: testInfo.title, repeat: testInfo.repeatEachIndex,
      before: frames[index - 1] ?? null, frame, after: frames[index + 1] ?? null })}`)
  })
  for (const frame of frames) if (frame.plate !== undefined) console.log(`PLATE ${JSON.stringify({ start: frame.start, ...frame.plate as object })}`)
  await testInfo.attach('frame-profile.json', { body: Buffer.from(JSON.stringify({ summary, frames })), contentType: 'application/json' })
}

export const installFrameProfile = (): void => {
  test.beforeEach(async ({ page }) => {
    const directory = process.env['S04_TRIAL_DIR']
    if (directory !== undefined) {
      const renderer = await page.evaluate(() => {
        const canvas = document.createElement('canvas')
        const gl = canvas.getContext('webgl')
        if (gl === null) return null
        const debug = gl.getExtension('WEBGL_debug_renderer_info')
        return { renderer: gl.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER), canvas: [canvas.width, canvas.height] }
      })
      writeFileSync(join(directory, 'renderer.json'), JSON.stringify(renderer))
      const deadline = Date.now() + 20_000
      while (!existsSync(join(directory, 'ready.json')) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      if (!existsSync(join(directory, 'ready.json'))) throw new Error('GPU affinity setup did not complete')
    }
    await startTrace(page)
  })
  test.afterEach(async ({ page }, testInfo) => { await endTrace(page, testInfo); await attachFrameProfile(page, testInfo) })
}

export const markProfileWindow = (boundary: 'start' | 'end'): void => {
  const directory = process.env['S04_TRIAL_DIR']
  if (directory !== undefined) writeFileSync(join(directory, `${boundary}.json`), JSON.stringify({ monotonicMs: Number(process.hrtime.bigint()) / 1e6 }))
}

export const recordProfileCanvas = async (page: Page): Promise<void> => {
  const directory = process.env['S04_TRIAL_DIR']
  if (directory === undefined) return
  const canvas = await page.evaluate(() => {
    const target = document.querySelector<HTMLCanvasElement>('#game-canvas')
    const gl = target?.getContext('webgl2') ?? target?.getContext('webgl')
    const debug = gl?.getExtension('WEBGL_debug_renderer_info')
    return { width: target?.width, height: target?.height, renderer: gl?.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER),
      frames: document.body.getAttribute('data-frames') }
  })
  writeFileSync(join(directory, 'game-canvas.json'), JSON.stringify(canvas))
}

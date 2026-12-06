import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { CDPSession, Page, TestInfo } from '@playwright/test'

type Event = { name?: string; ph?: string; pid?: number; tid?: number; ts?: number; dur?: number; args?: Record<string, unknown> }
type Trace = { traceEvents: Event[] }
type State = { session: CDPSession; maximumBuffer: number; frameStart: number; renderer: unknown }
let state: State | undefined
let completedSummary: string | undefined

export const startGcTrace = async (page: Page): Promise<void> => {
  const session = await page.context().newCDPSession(page)
  const renderer = await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('#game-canvas')
    const gl = canvas?.getContext('webgl2') ?? canvas?.getContext('webgl')
    const debug = gl?.getExtension('WEBGL_debug_renderer_info')
    return { width: canvas?.width, height: canvas?.height, renderer: gl?.getParameter(debug?.UNMASKED_RENDERER_WEBGL ?? gl.RENDERER) }
  })
  const current: State = { session, maximumBuffer: 0, frameStart: 0, renderer }
  state = current
  session.on('Tracing.bufferUsage', (event) => { current.maximumBuffer = Math.max(current.maximumBuffer, event.percentFull ?? 0) })
  await session.send('Tracing.start', {
    categories: 'toplevel,devtools.timeline,v8,blink.user_timing',
    options: 'record-until-full', transferMode: 'ReturnAsStream', bufferUsageReportingInterval: 1000,
  })
  current.frameStart = await page.evaluate(() => {
    performance.mark('s04-window-start')
    window.__s04GcTraceActive = true
    return Number(document.body.getAttribute('data-frames'))
  })
}

export const collectMajorGc = async (): Promise<void> => {
  if (state === undefined) throw new Error('trace not started')
  await state.session.send('HeapProfiler.collectGarbage')
}

const collectStream = async (session: CDPSession, stream: string): Promise<string> => {
  const parts: string[] = []
  while (true) {
    const part = await session.send('IO.read', { handle: stream })
    parts.push(part.base64Encoded ? Buffer.from(part.data, 'base64').toString('utf8') : part.data)
    if (part.eof) break
  }
  await session.send('IO.close', { handle: stream })
  return parts.join('')
}

export const finishGcTrace = async (page: Page, testInfo: TestInfo, name: string): Promise<{
  threadVerified: boolean; windowVerified: boolean; dataLoss: boolean | null; maximumBuffer: number
  forcedMajorCount: number; marks: number; frameDelta: number; renderer: unknown; taskVerified: boolean
}> => {
  const current = state
  state = undefined
  if (current === undefined) throw new Error('trace not started')
  const frameEnd = await page.evaluate(() => {
    window.__s04GcTraceActive = false
    performance.mark('s04-window-end')
    return Number(document.body.getAttribute('data-frames'))
  })
  const finished = new Promise<{ stream?: string; dataLossOccurred?: boolean }>((resolve) => current.session.once('Tracing.tracingComplete', resolve))
  await current.session.send('Tracing.end')
  const result = await finished
  if (result.stream === undefined) throw new Error('trace stream missing')
  const raw = await collectStream(current.session, result.stream)
  const trace = JSON.parse(raw) as Trace
  const start = trace.traceEvents.find((event) => event.name === 's04-window-start')
  const end = trace.traceEvents.find((event) => event.name === 's04-window-end')
  const sameThread = (event: Event): boolean => typeof start?.pid === 'number' && typeof start.tid === 'number'
    && event.pid === start.pid && event.tid === start.tid
  const marks = trace.traceEvents.filter((event) => event.name === 's04-frame' && sameThread(event) && event.ts !== undefined)
    .sort((a, b) => a.ts! - b.ts!)
  const tasks = trace.traceEvents.filter((event) => (event.name === 'ThreadControllerImpl::RunTask' || event.name === 'RunTask')
    && event.ph === 'X' && sameThread(event) && event.ts !== undefined && event.dur !== undefined && event.dur > 0)
  const taskVerified = tasks.some((task) => marks.some((mark) => task.ts! <= mark.ts! && mark.ts! < task.ts! + task.dur!))
  const major = trace.traceEvents.filter((event) => event.name === 'MajorGC' && event.ph === 'X' && sameThread(event)
    && event.ts !== undefined && event.dur !== undefined && event.dur > 0)
  const before = trace.traceEvents.find((event) => event.name === 's04-control-before' && sameThread(event))
  const after = trace.traceEvents.find((event) => event.name === 's04-control-after' && sameThread(event))
  const forcedMajor = before?.ts === undefined || after?.ts === undefined ? []
    : major.filter((event) => event.ts! >= before.ts! && event.ts! + event.dur! <= after.ts!)
  const longFrames = marks.slice(1).flatMap((next, index) => {
    const previous = marks[index]!
    const from = previous.ts!
    const to = next.ts!
    if (to - from <= 500_000) return []
    const overlap = major.filter((event) => event.ts! < to && event.ts! + event.dur! > from)
      .map((event) => ({ startUs: event.ts!, endUs: event.ts! + event.dur!,
        overlapStartUs: Math.max(from, event.ts!), overlapEndUs: Math.min(to, event.ts! + event.dur!), args: event.args }))
      .sort((a, b) => a.overlapStartUs - b.overlapStartUs)
    let union = 0
    let lastEnd = from
    for (const event of overlap) { union += Math.max(0, event.overlapEndUs - Math.max(lastEnd, event.overlapStartUs)); lastEnd = Math.max(lastEnd, event.overlapEndUs) }
    return [{ startUs: from, endUs: to, intervalMs: (to - from) / 1000, gcMs: union / 1000, gcPercent: 100 * union / (to - from), events: overlap }]
  })
  const summary = { name, status: name === 'preflight' ? testInfo.status : 'pending', renderer: current.renderer, start, end, marks: marks.length, taskVerified,
    frameStart: current.frameStart, frameEnd, frameDelta: frameEnd - current.frameStart,
    majorCount: major.length, forcedMajorCount: forcedMajor.length, before, after, major, longFrames, maximumBuffer: current.maximumBuffer, dataLoss: result.dataLossOccurred ?? null,
    threadVerified: start !== undefined && end !== undefined && sameThread(end) && marks.length > 0,
    windowVerified: start?.ts !== undefined && end?.ts !== undefined && marks.every((event) => event.ts! >= start.ts! && event.ts! <= end.ts!),
  }
  const directory = 'diagnostic-results'
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, `${name}-trace.json`), raw)
  await writeFile(join(directory, `${name}-summary.json`), JSON.stringify(summary, null, 2))
  completedSummary = name
  console.log(`GC_TRACE_SUMMARY ${JSON.stringify(summary)}`)
  await current.session.detach()
  return summary
}

export const traceStarted = (): boolean => state !== undefined

export const updateTraceStatus = async (testInfo: TestInfo, name: string): Promise<void> => {
  if (completedSummary !== name) return
  completedSummary = undefined
  const path = join('diagnostic-results', `${name}-summary.json`)
  const summary = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>
  summary['status'] = testInfo.status
  await writeFile(path, JSON.stringify(summary, null, 2))
  console.log(`GC_TRACE_STATUS ${JSON.stringify({ name, status: testInfo.status })}`)
}

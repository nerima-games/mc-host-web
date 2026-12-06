import { test, type Page, type TestInfo } from '@playwright/test'

export const attachFrameProfile = async (page: Page, testInfo: TestInfo): Promise<void> => {
  const frames = await page.evaluate(() => window.__mcFrameProfile ?? []).catch(() => [])
  const measured = testInfo.title.includes('#12') ? frames.filter((frame) => frame.measurement) : frames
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
  frames.forEach((frame, index) => {
    if (frame.duration > 500) console.log(`SLOW_FRAME ${JSON.stringify({ test: testInfo.title, repeat: testInfo.repeatEachIndex,
      before: frames[index - 1] ?? null, frame, after: frames[index + 1] ?? null })}`)
  })
  for (const frame of frames) if (frame.plate !== undefined) console.log(`PLATE ${JSON.stringify({ start: frame.start, ...frame.plate as object })}`)
  await testInfo.attach('frame-profile.json', { body: Buffer.from(JSON.stringify({ summary, frames })), contentType: 'application/json' })
}

export const installFrameProfile = (): void => {
  test.afterEach(async ({ page }, testInfo) => { await attachFrameProfile(page, testInfo) })
}

import { writeFile } from 'node:fs/promises'

let windowData
export async function installWebGlCounter(page) {
  await page.addInitScript({ path: 'e2e/helpers/webgl-counter.js' })
  windowData = {}
}

export async function frameAt(page, side) {
  const beforeNs = process.hrtime.bigint().toString()
  const observation = await page.locator('body').evaluate((body, phase) => {
    const frame = Number(body.getAttribute('data-frames'))
    const time = performance.now()
    const recorder = globalThis.__s04WebGL
    if (phase === 'start') { recorder.begin(); return { frame, time, gl: null } }
    return { frame, time, gl: recorder.end() }
  }, side)
  const afterNs = process.hrtime.bigint().toString()
  windowData[side] = { beforeNs, afterNs, frame: observation.frame, time: observation.time }
  if (side === 'end') windowData.gl = observation.gl
  return observation.frame
}

export async function saveGlTrial(testInfo, result, page) {
  if (windowData?.start && !windowData.end) {
    try { windowData.partialGl = await page.evaluate(() => globalThis.__s04WebGL.end()) }
    catch (error) { windowData.captureError = String(error) }
  }
  await writeFile(process.env['S04_RESULT_PATH'] ?? `diagnostic-results/trial-${process.env['S04_TRIAL'] ?? 'unknown'}.json`, JSON.stringify({ status: testInfo.status, result, window: windowData }))
  windowData = undefined
}

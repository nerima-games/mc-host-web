import { classifyBackend, type Environment } from './environment'
import type { Page } from '@playwright/test'

export type FrameWindow = {
  readonly requestedMs: number
  readonly timestamps: ReadonlyArray<number>
  readonly startedAt: number
  readonly finishedAt: number
}

export const measureFrameWindow = async (page: Page, durationMs: number): Promise<FrameWindow> => {
  if (!Number.isFinite(durationMs) || durationMs <= 0) throw new Error('duration must be positive and finite')
  return page.evaluate(`new Promise(resolve => { const timestamps = []; const startedAt = performance.now(); const sample = timestamp => { timestamps.push(timestamp); if (timestamp - timestamps[0] >= ${durationMs}) resolve({ requestedMs: ${durationMs}, timestamps, startedAt, finishedAt: performance.now() }); else requestAnimationFrame(sample); }; requestAnimationFrame(sample); })`)
}

export const readGraphicsEnvironment = async (page: Page, chromeArguments: ReadonlyArray<string>): Promise<Environment> => {
  const info = await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('#game-canvas')
    const gl = canvas?.getContext('webgl2') ?? canvas?.getContext('webgl')
    const debug = gl?.getExtension('WEBGL_debug_renderer_info')
    return {
      renderer: debug === undefined || debug === null ? null : String(gl?.getParameter(debug.UNMASKED_RENDERER_WEBGL)),
      vendor: debug === undefined || debug === null ? null : String(gl?.getParameter(debug.UNMASKED_VENDOR_WEBGL)),
      userAgent: navigator.userAgent,
    }
  })
  return { ...info, backend: classifyBackend(info.renderer), chromeArguments: [...chromeArguments] }
}


export const rotateView = async (page: Page): Promise<void> => {
  const start = performance.now()
  for (let step = 1; step <= 100; step += 1) {
    await page.mouse.move(640 + step * (Math.PI * 2 / 0.0022) / 100, 360)
    const remaining = start + step * 200 - performance.now()
    if (remaining > 0) await page.waitForTimeout(remaining)
  }
}

import { writeFile } from 'node:fs/promises'

import type { Page, TestInfo } from '@playwright/test'

export const unfreezeObservedFrames = async (page: Page): Promise<void> => {
  const result = await page.evaluate(async () => {
    const qa = window.__NERIMA_GAMES_QA__
    if (qa === undefined) throw new Error('missing QA transport')
    return qa.dispatch('screens.debug', 'unfreeze', null)
  })
  if (result._tag !== 'Success') throw new Error('unfreeze failed')
}

export const preserveObservedFrames = async (page: Page): Promise<void> => {
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext as (this: HTMLCanvasElement, kind: string, options?: unknown) => unknown
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      configurable: true,
      value(this: HTMLCanvasElement, kind: string, options?: Record<string, unknown>): unknown {
        return original.call(this, kind, kind === 'webgl' || kind === 'webgl2' ? { ...options, preserveDrawingBuffer: true } : options)
      },
    })
  })
}

export const recordObservedFrame = async (page: Page, testInfo: TestInfo, label: string, clip?: { x: number; y: number; width: number; height: number }, expectedCrack?: 'zero' | 'active'): Promise<void> => {
  const frame = await page.locator('#game-canvas').evaluate((canvas: HTMLCanvasElement) => {
    const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl')
    if (gl === null || !gl.getContextAttributes()?.preserveDrawingBuffer) throw new Error('preserved WebGL drawing buffer unavailable')
    const rect = canvas.getBoundingClientRect()
    return {
      data: canvas.toDataURL('image/png').split(',')[1]!,
      width: canvas.width,
      height: canvas.height,
      bufferWidth: gl.drawingBufferWidth,
      bufferHeight: gl.drawingBufferHeight,
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
      devicePixelRatio: window.devicePixelRatio,
      frames: document.body.getAttribute('data-frames'),
      crack: canvas.getAttribute('data-crack-stage'),
    }
  })
  const { data, ...metadata } = frame
  const screen = await page.screenshot({ ...(clip === undefined ? {} : { clip }), style: 'body *:not(#game-canvas):not(:has(#game-canvas)) { visibility: hidden !important; }' })
  const afterFrames = await page.locator('body').getAttribute('data-frames')
  console.log(`FRAME_OBSERVATION ${label} ${JSON.stringify({ ...metadata, afterFrames })}`)
  const bufferPath = testInfo.outputPath(`${label}-buffer.png`)
  const screenPath = testInfo.outputPath(`${label}-screen.png`)
  await writeFile(bufferPath, Buffer.from(data, 'base64'))
  await writeFile(screenPath, screen)
  await testInfo.attach(`${label}-buffer`, { path: bufferPath, contentType: 'image/png' })
  await testInfo.attach(`${label}-screen`, { path: screenPath, contentType: 'image/png' })
  if (metadata.frames === null || metadata.frames !== afterFrames) throw new Error(`frame changed during ${label} capture`)
  if (expectedCrack === 'zero' && metadata.crack !== '0') throw new Error(`crack stage changed during ${label} capture`)
  if (expectedCrack === 'active' && !(Number(metadata.crack) >= 6)) throw new Error(`crack stage changed during ${label} capture`)
}

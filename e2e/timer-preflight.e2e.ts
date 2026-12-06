import { mkdir, writeFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { installTimerDiagnostic, readTimerDiagnostic } from './helpers/timer-diagnostic'

test('records timer, message and animation callbacks', async ({ page }) => {
  let data: unknown = null
  try {
    await installTimerDiagnostic(page)
    await page.goto('about:blank')
    await page.evaluate(async () => {
      await Promise.all([
        new Promise<void>((resolve) => setTimeout(resolve, 0)),
        new Promise<void>((resolve) => { const channel = new MessageChannel(); channel.port1.onmessage = () => { channel.port1.close(); channel.port2.close(); resolve() }; channel.port2.postMessage('control') }),
        new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
      ])
    })
    data = await readTimerDiagnostic(page)
  } finally {
    await mkdir('diagnostic-results', { recursive: true })
    await writeFile('diagnostic-results/timer-preflight.json', JSON.stringify(data))
  }
  const observed = data as { events?: { kind: string; fired?: number }[]; overflow?: number } | null
  for (const kind of ['timeout', 'message', 'raf']) expect(observed?.events?.some((event) => event.kind === kind && event.fired !== undefined)).toBe(true)
  expect(observed?.overflow).toBe(0)
})

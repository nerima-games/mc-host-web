import type { Page } from '@playwright/test'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createHostSaveIndicator } from '../apps/web/entrypoints/host-save-indicator'
import { afterPress, holdAutosave, recordRuns, waitForIdleSave } from '../scripts/perf/save-quit-run'

const INTERVAL_MS = 5_000
const SAVE_MS = 4_000

// The host's own in-flight sharing, with its autosave timer and `requestFlush`.
const autosavingPage = async () => {
  vi.useFakeTimers({ now: 0 })
  const attributes = new Map<string, string>()
  const body = {
    setAttribute: (name: string, value: string): void => { attributes.set(name, value) },
    getAttribute: (name: string): string | null => attributes.get(name) ?? null,
  }
  vi.stubGlobal('window', { setInterval: (handler: () => void, delay: number) => setInterval(handler, delay) })
  vi.stubGlobal('document', { body })
  // Runs what would be sent into the page here, against the stubbed globals.
  const page = {
    addInitScript: async (source: (arg: number) => void, arg: number) => source(arg),
    evaluate: async (source: (arg: number) => unknown, arg: number) => source(arg),
  } as unknown as Page
  await holdAutosave(page, INTERVAL_MS)
  const indicator = createHostSaveIndicator({
    render: () => {},
    language: () => 'ja',
    retry: () => {},
    schedule: () => 0,
    cancel: () => {},
    shouldRender: undefined,
  })
  const requestFlush = async (): Promise<void> => {
    await indicator.request(() => new Promise((resolve) => setTimeout(resolve, SAVE_MS)), false)
    document.body.setAttribute('data-session-persistence', 'saved')
  }
  window.setInterval(() => indicator.automatic(() => void requestFlush()), INTERVAL_MS)
  return { page, requestFlush }
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('Save and Quit measurement run', () => {
  it('presses only when no save is running, so the whole save is timed', async () => {
    const { page, requestFlush } = await autosavingPage()
    await vi.advanceTimersByTimeAsync(INTERVAL_MS + 3_500)
    const idle = waitForIdleSave(page, 60_000)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await idle).toBe(true)
    const pressed = Date.now()
    const quit = requestFlush().then(() => Date.now() - pressed)
    await vi.advanceTimersByTimeAsync(SAVE_MS)
    expect(await quit).toBe(SAVE_MS)
  })

  it('reports a page that never finishes a save as not idle', async () => {
    const { page } = await autosavingPage()
    const idle = waitForIdleSave(page, 1_000)
    await vi.advanceTimersByTimeAsync(2_000)
    expect(await idle).toBe(false)
  })

  it('records what broke after the press', async () => {
    await expect(afterPress(async () => { throw new Error('Target page crashed\nstack') }))
      .resolves.toBe('保存して終了を記録できない: Error: Target page crashed')
  })

  it('keeps the runs already measured when a later one breaks', async () => {
    const written: number[][] = []
    let measured = 0
    const measure = async (): Promise<number> => {
      if (measured === 2) throw new Error('broke')
      return ++measured
    }
    await expect(recordRuns(5, measure, async (runs) => { written.push([...runs]) })).rejects.toThrow('broke')
    expect(written).toEqual([[1], [1, 2]])
  })
})

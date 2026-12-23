import type { Page } from '@playwright/test'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createHostSaveIndicator } from '../apps/web/entrypoints/host-save-indicator'
import { afterPress, holdAutosave, idleSave, recordRuns, waitForIdleSave } from '../scripts/perf/save-quit-run'
import { judgeT0 } from '../scripts/status/t0-records'

const INTERVAL_MS = 5_000
const SAVE_MS = 4_000

// The host's own in-flight sharing, with its autosave timer and `requestFlush`.
const finishes = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, SAVE_MS))

const autosavingPage = async (save: () => Promise<void> = finishes) => {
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
    await indicator.request(save, false)
    document.body.setAttribute('data-session-persistence', 'saved')
  }
  window.setInterval(() => indicator.automatic(() => void requestFlush().catch(() => {})), INTERVAL_MS)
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

  it.each([
    ['never finishes', (): Promise<void> => new Promise(() => {})],
    ['fails and never succeeds', (): Promise<void> => Promise.reject(new Error('quota'))],
  ])('throws, so that the run fails, when a save %s', async (_, save) => {
    const { page } = await autosavingPage(save)
    const idle = expect(waitForIdleSave(page, 20_000)).rejects.toThrow('保存が時間内に終わらない')
    await vi.advanceTimersByTimeAsync(21_000)
    await idle
  })

  it('takes a world that dirtied itself while waiting as no sample', async () => {
    const { page } = await autosavingPage()
    const saved = idleSave(page, 60_000, async () => 'keys')
    document.body.setAttribute('data-session-persistence', 'dirty')
    await vi.advanceTimersByTimeAsync(30_000)
    expect(await saved).toBeUndefined()
  })

  it('throws when the storage cannot be read before the press', async () => {
    const { page } = await autosavingPage()
    const saved = expect(idleSave(page, 60_000, () => Promise.reject(new Error('read broke')))).rejects.toThrow('read broke')
    await vi.advanceTimersByTimeAsync(30_000)
    await saved
  })

  it('records what broke after the press', async () => {
    await expect(afterPress(async () => { throw new Error('Target page crashed\nstack') }))
      .resolves.toBe('保存して終了を記録できない: Error: Target page crashed')
  })

  it('writes a run that breaks as a failed one and goes on', async () => {
    const written: string[][] = []
    let measured = 0
    const measure = async (): Promise<string> => {
      measured += 1
      if (measured === 2) throw new Error('Target crashed\nstack')
      return `run ${String(measured)}`
    }
    await recordRuns(3, measure, async (failure) => failure, async (runs) => { written.push([...runs]) })
    const failed = 'run を最後まで測れない: Error: Target crashed'
    expect(written).toEqual([['run 1'], ['run 1', failed], ['run 1', failed, 'run 3']])
  })

  it('has the aggregator fail the case for a run that broke before it had conditions', () => {
    const commit = 'a'.repeat(40)
    const run = { scenario: 'save-quit', runId: 'broke', commit, failure: '保存が時間内に終わらない', metrics: {} }
    const results = judgeT0({ commit, now: '2026-12-23T00:00:00Z', records: { schema: 't0/v1', runs: [run] } })
    expect(results.get('t1/R-08')?.verdict).toBe('fail')
  })
})

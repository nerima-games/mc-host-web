import type { Page } from '@playwright/test'

/** Lets `waitForIdleSave` stop the host's autosave timer. Call before the game's document loads. */
export const holdAutosave = async (page: Page, intervalMs: number): Promise<void> => {
  await page.addInitScript((interval) => {
    const hold = { armed: false, pass: 0 }
    Reflect.set(window, '__PERF_AUTOSAVE__', hold)
    const native = window.setInterval.bind(window)
    window.setInterval = ((handler: () => void, delay?: number) => native(delay !== interval ? handler : () => {
      if (hold.armed) {
        if (hold.pass === 0) return
        hold.pass -= 1
        // The host writes `saved` only once the save it started or joined has finished.
        document.body.setAttribute('data-session-persistence', 'measuring')
      }
      handler()
    }, delay)) as typeof window.setInterval
  }, intervalMs)
}

/**
 * Holds the autosave and waits until no save is running, so that a Save and Quit
 * pressed next times a whole save. False when that cannot be established.
 */
export const waitForIdleSave = (page: Page, limitMs: number): Promise<boolean> =>
  page.evaluate(async (limit) => {
    const hold = Reflect.get(window, '__PERF_AUTOSAVE__') as { armed: boolean; pass: number } | undefined
    if (hold === undefined) return false
    const body = document.body
    const write = body.setAttribute.bind(body)
    let dirtied = false
    body.setAttribute = (name: string, value: string) => {
      if (name === 'data-session-persistence' && value === 'dirty') dirtied = true
      write(name, value)
    }
    hold.armed = true
    const deadline = Date.now() + limit
    // Twice: the first save let through can leave a queued one behind it, which the second joins.
    for (let round = 0; round < 2; round += 1) {
      hold.pass = 1
      while (hold.pass > 0 || body.getAttribute('data-session-persistence') !== 'saved') {
        if (Date.now() >= deadline) return false
        await new Promise((resolve) => setTimeout(resolve, 50))
      }
    }
    return !dirtied
  }, limitMs)

/** Runs what follows the press; anything that breaks there is the run's failure. */
export const afterPress = async (steps: () => Promise<void>): Promise<string | null> => {
  try {
    await steps()
    return null
  } catch (error) {
    return `保存して終了を記録できない: ${String(error).split('\n')[0]!}`
  }
}

/** Writes after every run, so that a run that breaks cannot take the earlier ones with it. */
export const recordRuns = async <Run>(
  count: number,
  measure: () => Promise<Run>,
  write: (runs: ReadonlyArray<Run>) => Promise<void>,
): Promise<void> => {
  const runs: Run[] = []
  for (let run = 0; run < count; run += 1) {
    runs.push(await measure())
    await write(runs)
  }
}

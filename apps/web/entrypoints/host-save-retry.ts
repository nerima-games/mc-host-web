export const createHostSaveRetry = (context: {
  readonly schedule: (callback: () => void, delayMs: number) => number
  readonly cancel: (timer: number) => void
  readonly now: () => number
  readonly retry: () => void
}) => {
  let timer: number | undefined
  let blocked = false
  let disposed = false
  const clear = (): void => {
    if (timer !== undefined) context.cancel(timer)
    timer = undefined
  }
  return {
    automatic: (flush: () => void): void => { if (!blocked) flush() },
    failed: (nextRetryAt: number): void => {
      if (disposed) return
      clear()
      blocked = true
      timer = context.schedule(() => {
        timer = undefined
        context.retry()
      }, Math.max(0, (nextRetryAt - context.now()) * 1000))
    },
    started: (): void => { clear() },
    succeeded: (): void => { clear(); blocked = false },
    dispose: (): void => { disposed = true; clear() },
  }
}

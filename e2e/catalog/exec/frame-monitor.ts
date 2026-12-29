export type Monitor = {
  frames: number
  /** Frames whose state was read, each counted once. */
  samples: number
  drawnFrames: number
  skippedFrames: number
  pausedFrames: number
  pending: number
  failed: number
  /**
   * Frames without a sample: the page had no game yet, two readings were still under way,
   * or the reading saw a frame already counted.
   */
  missed: { booting: number; reading: number; repeated: number }
  violations: string[]
  /** The first reading of the loaded game, and how many frames the game had run before it. */
  first?: { readonly gameFrames: number; readonly snapshot: unknown }
}
export type MonitorWindow = Window & { __s16?: Monitor }

type Reading = {
  readonly pose: { readonly feetPosition: Readonly<Record<string, number>>; readonly yawRadians: number; readonly pitchRadians: number }
  readonly drawnFrames: number
}

/**
 * Reads the snapshot on each animation frame, with at most two readings under way.
 * Two readings can be answered from the same frame, so one counts only when the game has drawn
 * another frame since the last counted one. The simulation clock cannot tell: it moves on once a
 * tick, and the game draws several frames in one tick. A paused game draws none.
 * Runs in the page through `addInitScript`, so it can use nothing from this module.
 */
export const installMonitor = (): void => {
  const monitor: Monitor = { frames: 0, samples: 0, drawnFrames: 0, skippedFrames: 0, pausedFrames: 0, pending: 0, failed: 0, missed: { booting: 0, reading: 0, repeated: 0 }, violations: [] }
  ;(window as MonitorWindow).__s16 = monitor
  let underWay = 0
  let counted = -1
  const tick = (): void => {
    monitor.frames += 1
    monitor.drawnFrames = Number(document.body.dataset['frames'] ?? 0)
    monitor.skippedFrames = Number(document.body.dataset['skippedFrames'] ?? 0)
    if (document.body.dataset['sessionPaused'] === 'true') monitor.pausedFrames += 1
    const transport = window.__NERIMA_GAMES_QA__
    if (transport === undefined) monitor.missed.booting += 1
    else if (underWay === 2) monitor.missed.reading += 1
    else {
      underWay += 1
      monitor.pending += 1
      const gameFrames = Number(document.body.dataset['frames'] ?? 0)
      let accounted = false
      transport.dispatch('gameplay', 'snapshot', null).then((result) => {
        if (result._tag === 'Failure') {
          monitor.failed += 1
          accounted = true
          monitor.violations.push(`snapshot failed: ${JSON.stringify(result.error)}`)
          return
        }
        monitor.first ??= { gameFrames, snapshot: result.value }
        const { pose, drawnFrames } = result.value as Reading
        if (drawnFrames > counted) {
          monitor.samples += 1
          counted = drawnFrames
        } else monitor.missed.repeated += 1
        accounted = true
        const values = [pose.feetPosition['x'], pose.feetPosition['y'], pose.feetPosition['z'], pose.yawRadians, pose.pitchRadians]
        if (!values.every((value) => Number.isFinite(value)) && monitor.violations.length < 20) {
          monitor.violations.push(`non-finite pose: ${String(values)}`)
        }
      }).catch((error: unknown) => {
        if (!accounted) monitor.failed += 1
        monitor.violations.push(`snapshot threw: ${String(error)}`)
      }).finally(() => {
        underWay -= 1
        monitor.pending -= 1
      })
    }
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

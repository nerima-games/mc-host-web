export type Monitor = {
  frames: number
  /** Frames whose state was read, each counted once. */
  samples: number
  /**
   * Frames without a sample: the page had no game yet, two readings were still under way,
   * or the reading may have seen the same frame as one already counted.
   */
  missed: { booting: number; reading: number; repeated: number }
  violations: string[]
  /** The first reading of the loaded game, and how many frames the game had run before it. */
  first?: { readonly gameFrames: number; readonly snapshot: unknown }
}
export type MonitorWindow = Window & { __s16?: Monitor }

type Reading = {
  readonly pose: { readonly feetPosition: Readonly<Record<string, number>>; readonly yawRadians: number; readonly pitchRadians: number }
  readonly environmentalContact: { readonly simulationElapsedSecs: number }
}

/**
 * Reads the snapshot on each animation frame, with at most two readings under way.
 * Two overlapping readings can be answered from the same frame. The simulation clock moves on
 * with every frame the game runs, so a later clock proves another frame. While the clock stands
 * still, as in a paused game, only a reading that began after the last counted one ended counts.
 * Runs in the page through `addInitScript`, so it can use nothing from this module.
 */
export const installMonitor = (): void => {
  const monitor: Monitor = { frames: 0, samples: 0, missed: { booting: 0, reading: 0, repeated: 0 }, violations: [] }
  ;(window as MonitorWindow).__s16 = monitor
  let underWay = 0
  let counted = { clock: Number.NEGATIVE_INFINITY, endedAt: 0 }
  const tick = (): void => {
    monitor.frames += 1
    const transport = window.__NERIMA_GAMES_QA__
    if (transport === undefined) monitor.missed.booting += 1
    else if (underWay === 2) monitor.missed.reading += 1
    else {
      underWay += 1
      const beganAt = monitor.frames
      const gameFrames = Number(document.body.dataset['frames'] ?? 0)
      transport.dispatch('gameplay', 'snapshot', null).then((result) => {
        if (result._tag === 'Failure') {
          monitor.violations.push(`snapshot failed: ${JSON.stringify(result.error)}`)
          return
        }
        monitor.first ??= { gameFrames, snapshot: result.value }
        const { pose, environmentalContact: { simulationElapsedSecs: clock } } = result.value as Reading
        if (clock > counted.clock || (clock === counted.clock && beganAt > counted.endedAt)) {
          monitor.samples += 1
          counted = { clock, endedAt: monitor.frames }
        } else monitor.missed.repeated += 1
        const values = [pose.feetPosition['x'], pose.feetPosition['y'], pose.feetPosition['z'], pose.yawRadians, pose.pitchRadians]
        if (!values.every((value) => Number.isFinite(value)) && monitor.violations.length < 20) {
          monitor.violations.push(`non-finite pose: ${String(values)}`)
        }
      }).catch((error: unknown) => {
        monitor.violations.push(`snapshot threw: ${String(error)}`)
      }).finally(() => {
        underWay -= 1
      })
    }
    requestAnimationFrame(tick)
  }
  requestAnimationFrame(tick)
}

export const READ_ONLY_QA = [
  'runtime.qaCatalog',
  'perf.memory',
  'render.snapshotLighting',
  'gameplay.snapshot',
  'gameplay.autopilotObservation',
  'gameplay.stickyPistonSnapshot',
  'gameplay.redstoneFixturesSnapshot',
  'gameplay.railTrackSnapshot',
  'gameplay.boatWaterSnapshot',
  'audio.report',
  'audio.snapshot',
  'audio.scene',
  'pointer.state',
  'world.terrain',
] as const

export const isReadOnlyQa = (namespace: string, operation: string): boolean =>
  (READ_ONLY_QA as readonly string[]).includes(`${namespace}.${operation}`)

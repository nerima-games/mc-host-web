export const READ_ONLY_QA = [
  'runtime.qaCatalog',
  'perf.memory',
  'perf.columns',
  'perf.chunks',
  'perf.meshes',
  'hitFeedback.snapshot',
  'render.snapshotLighting',
  'gameplay.snapshot',
  'gameplay.autopilotObservation',
  'gameplay.stickyPistonSnapshot',
  'gameplay.redstoneFixturesSnapshot',
  'gameplay.redstoneRowSnapshot',
  'gameplay.railTrackSnapshot',
  'gameplay.boatWaterSnapshot',
  'gameplay.spawn.allowedAt',
  'audio.report',
  'audio.snapshot',
  'audio.scene',
  'pointer.state',
  'redstone.powerAt',
  'ui.visibleText',
  'world.terrain',
  'world.chunks',
] as const

export const isReadOnlyQa = (namespace: string, operation: string): boolean =>
  (READ_ONLY_QA as readonly string[]).includes(`${namespace}.${operation}`)

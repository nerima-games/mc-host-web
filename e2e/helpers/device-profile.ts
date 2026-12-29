export const deviceProfiles = [
  { name: 'L-render', args: [] },
  { name: 'L-cpu', args: [], cpuRate: 4 },
  { name: 'L-cores', args: [], cores: 2 },
  { name: 'L-memory', args: ['--js-flags=--max-old-space-size=1024'] },
  { name: 'H-distance', args: [], distance: 16 },
] as const

export type DeviceProfile = (typeof deviceProfiles)[number]

export const profileStatusTag = (profile: DeviceProfile): string => `@ledger:perf/lowspec/${profile.name}`

export const summarizeTimings = (ticks: readonly number[], frames: readonly number[]): {
  median: number | undefined; p95: number | undefined; ticksPerFrame: number | undefined
} => {
  const sorted = ticks.toSorted((a, b) => a - b)
  return {
    median: sorted.length === 0 ? undefined : (sorted[Math.floor((sorted.length - 1) / 2)]! + sorted[Math.floor(sorted.length / 2)]!) / 2,
    p95: sorted.length === 0 ? undefined : sorted[Math.ceil(sorted.length * 0.95) - 1],
    ticksPerFrame: frames.length === 0 ? undefined : frames.reduce((sum, count) => sum + count, 0) / frames.length,
  }
}

export const renderedColumnsComplete = (columns: Readonly<Record<string, string>>, expected: number): boolean =>
  Object.keys(columns).length === expected && Object.values(columns).every((state) => state === 'uploaded' || state === 'empty')

export const profileLaunchArgs = (base: readonly string[], profile: DeviceProfile): string[] => [
  ...base,
  ...profile.args,
]

export const readFrameCount = (value: string | null): number | undefined => {
  if (value === null || value.trim() === '') return undefined
  const count = Number(value)
  return Number.isSafeInteger(count) && count >= 0 ? count : undefined
}

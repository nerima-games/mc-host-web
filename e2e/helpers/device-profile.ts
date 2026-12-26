export const deviceProfiles = [
  { name: 'L-render', args: [] },
  { name: 'L-cpu', args: [], cpuRate: 4 },
  { name: 'L-cores', args: [], cores: 2 },
  { name: 'L-memory', args: ['--js-flags=--max-old-space-size=1024'] },
  { name: 'H-distance', args: [], distance: 16 },
] as const

export type DeviceProfile = (typeof deviceProfiles)[number]

export const profileLaunchArgs = (base: readonly string[], profile: DeviceProfile): string[] => [
  ...base,
  ...profile.args,
]

export const readFrameCount = (value: string | null): number | undefined => {
  if (value === null || value.trim() === '') return undefined
  const count = Number(value)
  return Number.isSafeInteger(count) && count >= 0 ? count : undefined
}

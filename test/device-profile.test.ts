import { describe, expect, it } from 'vitest'

import { deviceProfiles, profileLaunchArgs, readFrameCount } from '../e2e/helpers/device-profile'

describe('device profiles', () => {
  it.each(deviceProfiles)('preserves base launch arguments for $name', (profile) => {
    const base = ['--mute-audio', '--use-angle=swiftshader']
    expect(profileLaunchArgs(base, profile)).toEqual(expect.arrayContaining(base))
  })

  it('distinguishes an absent frame count from zero', () => {
    expect(readFrameCount(null)).toBeUndefined()
    expect(readFrameCount('')).toBeUndefined()
    expect(readFrameCount('0')).toBe(0)
    expect(readFrameCount('12')).toBe(12)
    expect(readFrameCount('invalid')).toBeUndefined()
  })
})

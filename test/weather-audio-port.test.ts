import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AudioDurationSecs,
  AudioGain,
  AudioHandleId,
  AudioPan,
  AudioSampleId,
  CUE_DEFINITIONS,
  type ToneHandle,
  type ToneRequest,
} from '@nerima-games/mc-audio'
import { Effect } from 'effect'

import { makeWeatherAudioPort, withBundledAmbientSamples } from '../apps/web/entrypoints/host-weather-audio'

// Without `ready` the fake answers synchronously, as the backend does for a
// tone that needs no sample load.
const harness = (ready?: Promise<void>) => {
  const played: ToneRequest[] = []
  const stopped: ToneHandle[] = []
  const gains: number[] = []
  const { port, clearPendingThunder } = makeWeatherAudioPort({
    playTone: (request) => {
      const admit = () => {
        played.push(request)
        return { id: AudioHandleId(played.length), accepted: true }
      }
      if (ready === undefined) return Effect.sync(admit)
      return Effect.promise(async () => {
        const tone = admit()
        await ready
        return tone
      })
    },
    stopTone: (handle) => Effect.sync(() => { stopped.push(handle) }),
    setToneGain: (_handle, gain) => Effect.sync(() => { gains.push(gain) }),
  })
  return { port, clearPendingThunder, played, stopped, gains }
}

const FADE = AudioDurationSecs(1)
const settled = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0) })

describe('makeWeatherAudioPort', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('loops the rain sample at the rainAmbient base gain', () => {
    const { port, played } = harness()

    port.createLoop('rain', AudioGain(1))

    expect(played).toHaveLength(1)
    expect(played[0]).toMatchObject({ soundId: 'rainAmbient', loop: true, gain: CUE_DEFINITIONS.rainAmbient.baseGain })
    expect(played[0]?.gain).toBe(0.16)
  })

  it('retunes a playing loop only when the gain changes, then stops it', async () => {
    const { port, stopped, gains } = harness()
    const handle = port.createLoop('rain', AudioGain(1))
    await settled()

    port.setLoopGain(handle, AudioGain(1), FADE)
    port.setLoopGain(handle, AudioGain(0.5), FADE)
    port.stopLoop(handle, FADE)

    expect(gains).toStrictEqual([0.08])
    expect(stopped).toHaveLength(1)
  })

  it('stops a loop that was stopped while its sample was still loading', async () => {
    let load = (): void => {}
    const { port, stopped } = harness(new Promise((resolve) => { load = resolve }))
    const handle = port.createLoop('rain', AudioGain(1))

    port.stopLoop(handle, FADE)
    load()
    await settled()

    expect(stopped).toHaveLength(1)
  })

  it('applies a gain set while the sample was still loading', async () => {
    let load = (): void => {}
    const { port, gains } = harness(new Promise((resolve) => { load = resolve }))
    const handle = port.createLoop('rain', AudioGain(1))

    port.setLoopGain(handle, AudioGain(0.5), FADE)
    load()
    await settled()

    expect(gains).toStrictEqual([0.08])
  })

  it('plays thunder at the thunderClap base gain', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('window', globalThis)
    const { port, played } = harness()

    port.playThunder({ delaySecs: AudioDurationSecs(2), gain: AudioGain(0.5), pan: AudioPan(0) })
    await vi.advanceTimersByTimeAsync(2_000)

    expect(played).toHaveLength(1)
    expect(played[0]?.gain).toBeCloseTo(0.5 * 0.46)
  })

  it('cancels pending thunder', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('window', globalThis)
    const { port, clearPendingThunder, played } = harness()

    port.playThunder({ delaySecs: AudioDurationSecs(2), gain: AudioGain(1), pan: AudioPan(0) })
    clearPendingThunder()
    await vi.advanceTimersByTimeAsync(2_000)

    expect(played).toHaveLength(0)
  })
})

describe('withBundledAmbientSamples', () => {
  it.each(['rainAmbient', 'caveAmbient'])('points %s at the recording shipped by mc-audio', (cue) => {
    const source = withBundledAmbientSamples(new Map()).get(AudioSampleId(cue))

    expect(source).toMatchObject({ kind: 'url', url: expect.stringContaining(cue) })
  })
})

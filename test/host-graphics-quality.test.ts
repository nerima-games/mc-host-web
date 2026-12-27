import { describe, expect, it } from 'vitest'

import { QUALITY_PRESETS, type QualityPreset } from '@nerima-games/mc-render'

import { createHostGraphicsQuality, type GraphicsSettings } from '../apps/web/entrypoints/host-graphics-quality'

const setup = (settings: GraphicsSettings, softwareRenderer = false) => {
  const published: Array<readonly [QualityPreset, boolean]> = []
  const graphics = createHostGraphicsQuality(softwareRenderer, settings, (preset, adaptive) => { published.push([preset, adaptive]) })
  let nowSecs = 100
  const run = (frames: number, fps: number): void => {
    for (let frame = 0; frame < frames; frame += 1) {
      nowSecs += 1 / fps
      graphics.observeFrame(nowSecs)
    }
  }
  return { graphics, published, run, nowMs: () => nowSecs * 1_000 }
}

/** Runs until the preset changes, so that a test does not repeat mc-render's frame counts. */
const untilChange = ({ graphics, run }: ReturnType<typeof setup>, fps: number): QualityPreset => {
  const before = graphics.preset()
  for (let frame = 0; frame < 200 && graphics.preset() === before; frame += 1) run(1, fps)
  return graphics.preset()
}

describe('host graphics quality', () => {
  it('starts from the renderer when the player has not chosen, and from the choice otherwise', () => {
    expect(setup({ adaptiveQuality: true }).published).toEqual([['high', true]])
    expect(setup({ adaptiveQuality: true }, true).published).toEqual([['low', true]])
    const chosen = setup({ adaptiveQuality: false, graphicsQuality: 'medium' }, true)
    expect(chosen.published).toEqual([['medium', false]])
    expect(chosen.graphics.quality()).toBe(QUALITY_PRESETS.medium)
  })

  it('draws ultra without the god rays that brighten the whole picture', () => {
    const { graphics } = setup({ adaptiveQuality: false, graphicsQuality: 'ultra' })
    expect(graphics.quality()).toEqual({ ...QUALITY_PRESETS.ultra, godRaysEnabled: false })
    expect(graphics.quality()).toBe(graphics.quality())
  })

  it('lowers one preset at a time while frames stay slow', () => {
    const f = setup({ adaptiveQuality: true })
    expect(f.graphics.adaptive()).toEqual({ enabled: true, step: 0, lastChangeAtMs: null, reason: null })
    expect(untilChange(f, 30)).toBe('medium')
    expect(f.graphics.adaptive()).toEqual({ enabled: true, step: 1, lastChangeAtMs: f.nowMs(), reason: 'downgrade' })
    expect(untilChange(f, 30)).toBe('low')
    f.run(200, 30)
    expect(f.published.map(([preset]) => preset)).toEqual(['high', 'medium', 'low'])
    expect(f.graphics.adaptive().step).toBe(2)
  })

  it('ignores one long stall and uneven frames that are fast on average', () => {
    const f = setup({ adaptiveQuality: true })
    f.run(30, 60)
    f.run(1, 0.2)
    f.run(30, 60)
    for (let pair = 0; pair < 60; pair += 1) { f.run(1, 40); f.run(1, 120) }
    expect(f.published).toEqual([['high', true]])
  })

  it('lowers the preset within two seconds of counted time on a very slow machine', () => {
    const f = setup({ adaptiveQuality: true })
    f.run(1, 1.6)
    f.run(3, 1.6)
    expect(f.graphics.preset()).toBe('high')
    f.run(1, 1.6)
    expect(f.graphics.preset()).toBe('medium')
    expect(f.graphics.adaptive()).toEqual({ enabled: true, step: 1, lastChangeAtMs: f.nowMs(), reason: 'downgrade' })
    f.run(23, 1.6)
    expect(f.graphics.preset()).toBe('medium')
    f.run(1, 1.6)
    expect(f.graphics.preset()).toBe('low')
  })

  it('keeps the preset when a fast frame interrupts very slow ones', () => {
    const f = setup({ adaptiveQuality: true })
    f.run(1, 60)
    for (let group = 0; group < 3; group += 1) { f.run(3, 1.6); f.run(1, 60) }
    expect(f.published).toEqual([['high', true]])
  })

  it('counts uneven frames that are slow on average', () => {
    const f = setup({ adaptiveQuality: true })
    for (let group = 0; group < 30; group += 1) { f.run(2, 200); f.run(1, 8) }
    expect(f.graphics.preset()).not.toBe('high')
  })

  it('never goes above the preset the player chose', () => {
    const f = setup({ adaptiveQuality: true, graphicsQuality: 'medium' })
    f.run(200, 144)
    expect(f.published).toEqual([['medium', true]])
    expect(untilChange(f, 30)).toBe('low')
    expect(untilChange(f, 144)).toBe('medium')
    expect(f.graphics.adaptive()).toMatchObject({ step: 0, reason: 'recover' })
    f.run(200, 144)
    expect(f.graphics.preset()).toBe('medium')
  })

  it('stops returning to a preset that was too slow twice, until a graphics setting changes', () => {
    const f = setup({ adaptiveQuality: true })
    expect(untilChange(f, 30)).toBe('medium')
    expect(untilChange(f, 144)).toBe('high')
    expect(untilChange(f, 30)).toBe('medium')
    f.run(400, 144)
    expect(f.graphics.preset()).toBe('medium')
    f.graphics.apply({ adaptiveQuality: true })
    expect(f.graphics.preset()).toBe('medium')
    f.graphics.apply({ adaptiveQuality: true, graphicsQuality: 'ultra' })
    expect(f.graphics.preset()).toBe('ultra')
    expect(untilChange(f, 30)).toBe('high')
    expect(untilChange(f, 144)).toBe('ultra')
  })

  it('returns to a preset the player picks, also when it is the one the renderer had set', () => {
    const f = setup({ adaptiveQuality: true })
    expect(untilChange(f, 30)).toBe('medium')
    f.graphics.apply({ adaptiveQuality: true, graphicsQuality: 'high' })
    expect(f.graphics.preset()).toBe('high')
    expect(f.graphics.adaptive()).toEqual({ enabled: true, step: 0, lastChangeAtMs: null, reason: null })
  })

  it('returns to the chosen preset and stays there when adjustment is turned off', () => {
    const f = setup({ adaptiveQuality: true })
    untilChange(f, 30)
    f.graphics.apply({ adaptiveQuality: false })
    f.run(200, 10)
    expect(f.graphics.preset()).toBe('high')
    expect(f.graphics.adaptive()).toEqual({ enabled: false, step: 0, lastChangeAtMs: null, reason: null })
  })
})

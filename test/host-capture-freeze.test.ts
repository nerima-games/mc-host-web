import { readFileSync } from 'node:fs'
import { Effect } from 'effect'
import { describe, expect, it, vi } from 'vitest'
import { createCaptureFreeze } from '../apps/web/entrypoints/host-capture-freeze'

const mainSource = readFileSync(new URL('../apps/web/main.ts', import.meta.url), 'utf8')

const animation = (playState: string) => ({ playState, pause: vi.fn(), play: vi.fn() })

const fixture = (animations: ReadonlyArray<ReturnType<typeof animation>>) => {
  let frozen = false
  const clock = {
    isFrozen: () => frozen,
    freeze: vi.fn(() => Effect.sync(() => { frozen = true })),
    unfreeze: vi.fn(() => Effect.sync(() => { frozen = false })),
  }
  const discardInput = vi.fn()
  const refreshSettingsPersistence = vi.fn()
  const freezeApi = createCaptureFreeze({
    clock,
    getAnimations: () => animations as never,
    discardInput,
    refreshSettingsPersistence,
  })
  return { clock, discardInput, refreshSettingsPersistence, ...freezeApi }
}

describe('capture freeze', () => {
  it('pauses only the running animations and resumes exactly those', () => {
    const running = animation('running')
    const idle = animation('paused')
    const subject = fixture([running, idle])
    subject.freeze()
    expect(running.pause).toHaveBeenCalledOnce()
    expect(idle.pause).not.toHaveBeenCalled()
    subject.unfreeze()
    expect(running.play).toHaveBeenCalledOnce()
    expect(idle.play).not.toHaveBeenCalled()
  })

  it('ignores a second freeze and an unfreeze that has nothing to resume', () => {
    const running = animation('running')
    const subject = fixture([running])
    subject.unfreeze()
    expect(subject.discardInput).not.toHaveBeenCalled()
    subject.freeze()
    subject.freeze()
    expect(subject.clock.freeze).toHaveBeenCalledOnce()
    expect(running.pause).toHaveBeenCalledOnce()
    subject.unfreeze()
    subject.unfreeze()
    expect(subject.clock.unfreeze).toHaveBeenCalledOnce()
    expect(running.play).toHaveBeenCalledOnce()
  })

  it('drops the input that piled up while frozen and refreshes the settings display once', () => {
    const subject = fixture([])
    subject.freeze()
    expect(subject.discardInput).not.toHaveBeenCalled()
    subject.unfreeze()
    expect(subject.discardInput).toHaveBeenCalledOnce()
    expect(subject.refreshSettingsPersistence).toHaveBeenCalledOnce()
  })
})

describe('capture freeze wiring in main.ts', () => {
  it('stops the frame loop, the save indicator, and the settings view through the same clock', () => {
    expect(mainSource).toContain('isFrozen: __SCREENS_DEBUG__ ? () => screensClock?.isFrozen() ?? false : undefined')
    const gates = mainSource.match(/__SCREENS_DEBUG__ \? \(\) => !screensClock\?\.isFrozen\(\) : undefined/g) ?? []
    expect(gates).toHaveLength(2)
    expect(mainSource).toContain('createHostSaveIndicator(saveIndicator, (status) => { saveIndicatorStatus = status },\n    __SCREENS_DEBUG__')
    expect(mainSource).toContain('shouldRender: __SCREENS_DEBUG__')
    expect(mainSource).toContain('clock: screensClock')
  })
})

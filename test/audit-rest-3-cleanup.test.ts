import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { clearOnSaveStateChange } from '../apps/web/entrypoints/host-save-snapshot'

afterEach(() => { vi.unstubAllGlobals() })

describe('boot resource cleanup', () => {
  it('disconnects the save state observer when its owner closes', () => {
    const disconnect = vi.fn()
    const observe = vi.fn()
    vi.stubGlobal('MutationObserver', class { observe = observe; disconnect = disconnect })
    const stop = clearOnSaveStateChange({} as Node, () => {})
    expect(observe).toHaveBeenCalledOnce()
    expect(stop).toBeTypeOf('function')
    if (typeof stop === 'function') stop()
    expect(disconnect).toHaveBeenCalledOnce()
  })

  it('registers debug cleanup immediately after creating the overlay', () => {
    const main = readFileSync(new URL('../apps/web/main.ts', import.meta.url), 'utf8')
    const acquired = main.indexOf('const { debugOverlay, dispose: disposeDebugOverlay }')
    const registered = main.indexOf('Scope.addFinalizer(gameplayScope, Effect.sync(disposeDebugOverlay))')
    const streaming = main.indexOf('const STREAM_RADIUS_CHUNKS')
    expect(acquired).toBeGreaterThan(-1)
    expect(registered).toBeGreaterThan(acquired)
    expect(registered).toBeLessThan(streaming)
  })
})

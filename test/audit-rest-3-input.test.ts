import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPlayerUiRuntimeHarness, FakeElement } from './helpers/player-ui-runtime-harness'
import { createHostWorkstations } from '../apps/web/entrypoints/host-workstations'
import { createPlayerUiRuntime } from '../apps/web/player-ui-runtime'

afterEach(() => { vi.unstubAllGlobals() })

describe('visit input cleanup', () => {
  it('removes the trade listener at visit close', () => {
    vi.stubGlobal('Element', FakeElement)
    const tradeParent = new FakeElement()
    const oldFrame = vi.fn()
    const newFrame = vi.fn()
    const previous = createHostWorkstations({ tradeParent, deferToFrameBoundary: oldFrame } as never)
    previous.dispose()
    const current = createHostWorkstations({ tradeParent, deferToFrameBoundary: newFrame } as never)
    const close = new FakeElement()
    close.setAttribute('data-trade-close', 'true')
    tradeParent.dispatch('click', close)
    expect(oldFrame).not.toHaveBeenCalled()
    expect(newFrame).toHaveBeenCalledOnce()
    current.dispose()
  })

  it('removes all inventory listeners before the same parent is used again', () => {
    const harness = createPlayerUiRuntimeHarness()
    const dispose = harness.runtime.installInventoryListeners()
    expect([...harness.elements.inventoryParent.listeners.values()].flat()).toHaveLength(10)
    expect(dispose).toBeTypeOf('function')
    if (typeof dispose === 'function') dispose()
    expect([...harness.elements.inventoryParent.listeners.values()].flat()).toHaveLength(0)
    const second = harness.runtime.installInventoryListeners()
    expect([...harness.elements.inventoryParent.listeners.values()].flat()).toHaveLength(10)
    if (typeof second === 'function') second()
  })

  it('routes an inventory click only to the second visit', () => {
    const harness = createPlayerUiRuntimeHarness()
    const oldFrame = vi.fn()
    const newFrame = vi.fn()
    const previous = createPlayerUiRuntime({ ...harness.context, deferToFrameBoundary: oldFrame })
    const current = createPlayerUiRuntime({ ...harness.context, deferToFrameBoundary: newFrame })
    const removePrevious = previous.installInventoryListeners()
    previous.setInventoryOpen(true, 'player')
    removePrevious()
    const removeCurrent = current.installInventoryListeners()
    const slot = harness.makeSlot('hotbar', 0)
    harness.elements.inventoryParent.dispatch('click', slot)
    expect(oldFrame).not.toHaveBeenCalled()
    expect(newFrame).toHaveBeenCalledOnce()
    removeCurrent()
  })

  it('cancels pending debounce and rejects further save requests on exit', () => {
    const harness = createPlayerUiRuntimeHarness()
    harness.runtime.markSessionDirty()
    expect(harness.state.debounceTimer).toBe(1)
    const stop = Reflect.get(harness.runtime, 'stopPendingSaves') as (() => void) | undefined
    expect(stop).toBeTypeOf('function')
    stop?.()
    expect(harness.context.clearDebounce).toHaveBeenCalledWith(1)
    harness.runtime.markSessionDirty()
    expect(harness.context.scheduleDebounce).toHaveBeenCalledOnce()
  })
})

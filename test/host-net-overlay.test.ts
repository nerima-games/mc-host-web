import { describe, expect, it, vi } from 'vitest'

import { bindPlayerListKey, createHostNetOverlay, RECONNECT_DELAYS_SECS, type ConnectionSample } from '../apps/web/entrypoints/host-net-overlay'
import { createOverlayDom } from './helpers/overlay-dom'

const setup = (probeServer: () => Promise<boolean> = async () => false) => {
  const dom = createOverlayDom()
  const context = {
    factory: dom.factory,
    parent: dom.parent,
    releasePointer: vi.fn(),
    sendChat: vi.fn(),
    probeServer: vi.fn(probeServer),
    rejoin: vi.fn(),
    quitToTitle: vi.fn(),
  }
  return { dom, context, overlay: createHostNetOverlay(context) }
}

const sample = (latencyMs: number | undefined, closed = false): ConnectionSample =>
  ({ closed, latencyMs, server: 'localhost:8080', players: ['Steve', 'Alex'] })

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 5; turn += 1) await Promise.resolve()
}

describe('player-list key', () => {
  const press = () => {
    const listeners = new Map<string, (event: { code: string; preventDefault: () => void }) => void>()
    const hold = vi.fn()
    let capturing = true
    bindPlayerListKey({ on: (type, listener) => listeners.set(type, listener), capturing: () => capturing, hold })
    const fire = (type: string, code = 'Tab') => {
      const preventDefault = vi.fn()
      listeners.get(type)?.({ code, preventDefault })
      return preventDefault
    }
    return { fire, hold, release: () => { capturing = false } }
  }

  it('takes Tab only while the game holds the pointer', () => {
    const { fire, hold, release } = press()

    expect(fire('keydown')).toHaveBeenCalledOnce()
    expect(hold).toHaveBeenLastCalledWith(true)
    fire('keyup')
    expect(hold).toHaveBeenLastCalledWith(false)
    release()
    hold.mockClear()
    expect(fire('keydown')).not.toHaveBeenCalled()
    expect(hold).not.toHaveBeenCalled()
  })

  it('lets go of the list when the window loses focus', () => {
    const { fire, hold } = press()

    fire('keydown')
    fire('blur', '')
    expect(hold).toHaveBeenLastCalledWith(false)
  })
})

describe('multiplayer overlay', () => {
  it('lists the players while the key is held, without becoming a modal', () => {
    const { dom, overlay } = setup()

    overlay.holdPlayerList(true)
    overlay.update(0, sample(undefined))
    expect(dom.screenState('S19')).toBeUndefined()
    overlay.update(1, sample(40))
    expect(dom.screenState('S19')).toBe('playerList')
    expect(overlay.modal.isOpen()).toBe(false)
    overlay.holdPlayerList(false)
    overlay.update(2, sample(40))
    expect(dom.screenState('S19')).toBeUndefined()
  })

  it('opens the chat as a modal and closes it on dismiss', () => {
    const { dom, context, overlay } = setup()

    overlay.openChat()
    overlay.update(0, undefined)

    expect(context.releasePointer).toHaveBeenCalledOnce()
    expect(overlay.modal.isOpen()).toBe(true)
    expect(dom.screenState('S19')).toBe('typing')
    overlay.modal.dismiss()
    overlay.update(1, undefined)
    expect(overlay.modal.isOpen()).toBe(false)
    expect(dom.screenState('S19')).toBeUndefined()
  })

  it('warns only after the connection has stayed slow for five seconds', () => {
    const { dom, overlay } = setup()
    const slow = sample(600, false)

    overlay.update(10, slow)
    overlay.update(14.9, slow)
    expect(dom.screenState('S19')).toBeUndefined()
    overlay.update(15, slow)
    expect(dom.screenState('S19')).toBe('unstable')
    overlay.update(16, sample(500, false))
    expect(dom.screenState('S19')).toBeUndefined()
  })

  it('tries five times on the specified schedule, then gives up', async () => {
    const { dom, context, overlay } = setup()
    const lost = sample(undefined, true)

    let now = 0
    overlay.update(now, lost)
    expect(dom.screenState('S19')).toBe('disconnected')
    expect(overlay.modal.isOpen()).toBe(true)
    for (const delay of RECONNECT_DELAYS_SECS) {
      overlay.update(now + delay - 0.1, lost)
      const before = context.probeServer.mock.calls.length
      now += delay
      overlay.update(now, lost)
      expect(context.probeServer.mock.calls.length).toBe(before + 1)
      await settle()
    }
    overlay.update(now + 600, lost)

    expect(context.probeServer).toHaveBeenCalledTimes(RECONNECT_DELAYS_SECS.length)
    expect(context.rejoin).not.toHaveBeenCalled()
    overlay.modal.dismiss()
    expect(overlay.modal.isOpen()).toBe(true)
  })

  it('gives up instead of rejoining once another page has taken the player over', async () => {
    const { dom, context, overlay } = setup(async () => true)
    const replaced = { ...sample(undefined, true), replaced: true }

    overlay.update(0, replaced)
    overlay.update(RECONNECT_DELAYS_SECS[0], replaced)
    await settle()

    expect(context.rejoin).not.toHaveBeenCalled()
    expect(dom.screenState('S19')).toBe('disconnected')
    expect(dom.byTestId('btn-S19-reconnect').attributes.has('hidden')).toBe(true)
  })

  it('rejoins once the server answers', async () => {
    const { context, overlay } = setup(async () => true)

    overlay.update(0, sample(undefined, true))
    overlay.update(2, sample(undefined, true))
    await settle()

    expect(context.rejoin).toHaveBeenCalledOnce()
  })
})

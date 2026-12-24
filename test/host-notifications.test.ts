import { describe, expect, it, vi } from 'vitest'
import type { DomHoverElement } from '@nerima-games/mx-ui'

import { createHostNotifications, markRejoin, takeRejoinMark, type HostNotificationKind } from '../apps/web/entrypoints/host-notifications'
import { createOverlayDom, FakeElement } from './helpers/overlay-dom'

class HoverElement extends FakeElement {
  removeEventListener(type: string): void { this.listeners.delete(type) }
}

const setup = (language: 'ja' | 'en' = 'ja') => {
  const dom = createOverlayDom()
  const slots: Array<HoverElement> = []
  let now = 0
  const notifications = createHostNotifications({
    factory: dom.factory,
    createHoverElement: () => {
      const slot = new HoverElement()
      slots.push(slot)
      return slot as unknown as DomHoverElement
    },
    parent: dom.parent,
    language: () => language,
    now: () => now,
  })
  const shown = () => slots.filter((slot) => !slot.attributes.has('hidden'))
  return { notifications, shown, advance: (ms: number) => { now += ms; notifications.update() } }
}

const memoryStorage = () => {
  const items = new Map<string, string>()
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => { items.set(key, value) },
    removeItem: (key: string) => { items.delete(key) },
  }
}

describe('createHostNotifications', () => {
  it.each<[HostNotificationKind, string, string]>([
    ['spawnSet', 'ja', 'リスポーン地点を設定しました'],
    ['reconnected', 'ja', '再接続しました'],
    ['travelFailed', 'ja', '移動できませんでした'],
  ])('shows the %s text', (kind, _language, expected) => {
    const { notifications, shown } = setup()
    notifications.push(kind)
    expect(shown().map((slot) => [slot.attributes.get('data-testid'), slot.attributes.get('aria-label')]))
      .toEqual([[`toast-${kind}`, expected]])
  })

  it('uses the language current at the push', () => {
    const { notifications, shown } = setup('en')
    notifications.push('travelFailed')
    expect(shown()[0]?.attributes.get('aria-label')).not.toBe('移動できませんでした')
  })

  it('expires a notification after five seconds of updates', () => {
    const { notifications, shown, advance } = setup()
    notifications.push('spawnSet')
    advance(4_999)
    expect(shown()).toHaveLength(1)
    advance(1)
    expect(shown()).toHaveLength(0)
  })
})

describe('the rejoin mark', () => {
  it('is read once after it was set', () => {
    const storage = memoryStorage()
    expect(takeRejoinMark(() => storage)).toBe(false)
    markRejoin(() => storage)
    expect(takeRejoinMark(() => storage)).toBe(true)
    expect(takeRejoinMark(() => storage)).toBe(false)
  })

  it('is skipped when session storage is blocked', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const blocked = (): never => { throw new Error('blocked') }
    expect(() => markRejoin(blocked)).not.toThrow()
    expect(takeRejoinMark(blocked)).toBe(false)
    warn.mockRestore()
  })
})

import { describe, expect, it, vi } from 'vitest'
import type { DomHoverElement } from '@nerima-games/mx-ui'

import { createHostNotifications, markRejoin, takeRejoinMark, type HostNotificationKind } from '../apps/web/entrypoints/host-notifications'
import { createOverlayDom, FakeElement } from './helpers/overlay-dom'

class HoverElement extends FakeElement {
  removeEventListener(type: string): void { this.listeners.delete(type) }
}

const setup = (initial: 'ja' | 'en' = 'ja', rejoined = false) => {
  let language = initial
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
    parent: Object.assign(dom.parent, { replaceChildren: () => { dom.parent.children.length = 0 } }),
    language: () => language,
    now: () => now,
    rejoined,
  })
  const shown = () => slots.filter((slot) => !slot.attributes.has('hidden'))
  return {
    notifications,
    shown,
    mounted: () => dom.parent.children.length,
    switchTo: (next: 'ja' | 'en') => { language = next; notifications.relabel() },
    advance: (ms: number, connected = false) => { now += ms; notifications.update(connected) },
  }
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

  it('announces a rejoin only once the connection is established, and only once', () => {
    const { shown, advance } = setup('ja', true)
    advance(10_000)
    expect(shown()).toHaveLength(0)
    advance(16, true)
    expect(shown().map((slot) => slot.attributes.get('data-testid'))).toEqual(['toast-reconnected'])
    advance(5_000, true)
    expect(shown()).toHaveLength(0)
  })

  it('announces nothing on a connection that does not follow a rejoin', () => {
    const { shown, advance } = setup()
    advance(16, true)
    expect(shown()).toHaveLength(0)
  })

  it('redraws the visible notifications in the new language with the time they had left', () => {
    const { notifications, shown, mounted, switchTo, advance } = setup('ja')
    notifications.push('travelFailed')
    advance(5_000)
    notifications.push('spawnSet')
    advance(2_000)
    const before = shown().length
    // The redrawn view builds new slots, so the old ones are no longer under the parent.
    switchTo('en')
    expect(mounted()).toBe(1)
    const redrawn = shown().slice(before)
    expect(redrawn.map((slot) => slot.attributes.get('data-testid'))).toEqual(['toast-spawnSet'])
    expect(redrawn[0]?.attributes.get('aria-label')).not.toMatch(/[\u3040-\u30ff\u4e00-\u9fff]/u)
    advance(2_999)
    expect(redrawn[0]?.attributes.has('hidden')).toBe(false)
    advance(1)
    expect(redrawn[0]?.attributes.has('hidden')).toBe(true)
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

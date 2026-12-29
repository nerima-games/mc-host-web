import { AchievementIdSchema, DomainEventSchema } from '@nerima-games/mc-kernel'
import type { DomainEventBusApi } from '@nerima-games/mc-sim'
import { Effect, Schema } from 'effect'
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
    elapse: (ms: number) => { now += ms },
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

const event = Schema.decodeUnknownSync(DomainEventSchema)
const unlocked = (achievement: typeof AchievementIdSchema.Encoded) =>
  event({ _tag: 'AchievementUnlocked', tick: 1, player: 'player', achievement })
const levelUp = (level: number) =>
  event({ _tag: 'LevelUp', tick: 1, entity: 'player', position: { dimension: 'overworld', x: 0, y: 64, z: 0 }, level })

describe('announcing gameplay events', () => {
  const observed = (initial: 'ja' | 'en' = 'ja') => {
    const host = setup(initial)
    const published: Array<string> = []
    const bus = host.notifications.observeBus({
      publish: (value: ReturnType<typeof event>) => Effect.sync(() => { published.push(value._tag) }),
    } as unknown as DomainEventBusApi)
    return {
      ...host,
      published,
      publish: (value: ReturnType<typeof event>) => Effect.runSync(bus.publish(value)),
      texts: () => host.shown().map((slot) => [slot.attributes.get('data-testid'), slot.attributes.get('role'), slot.attributes.get('aria-label')]),
    }
  }

  it('names an unlocked advancement and still delivers the event', () => {
    const { publish, published, texts } = observed()
    publish(unlocked('minecraft:story/mine_diamond'))
    expect(texts()).toEqual([['toast-advancement', 'status', '進捗を達成: ダイヤモンド！']])
    expect(published).toEqual(['AchievementUnlocked'])
  })

  it('announces only every fifth level, and delivers them all', () => {
    const { publish, published, texts } = observed()
    for (const level of [1, 4, 5, 6]) publish(levelUp(level))
    expect(texts()).toEqual([['toast-levelUp', 'status', 'レベル 5 になりました']])
    expect(published).toEqual(['LevelUp', 'LevelUp', 'LevelUp', 'LevelUp'])
  })

  it('redraws an advancement in the new language', () => {
    const { publish, shown, switchTo } = observed()
    publish(unlocked('minecraft:story/root'))
    const before = shown().length
    switchTo('en')
    expect(shown().slice(before).map((slot) => slot.attributes.get('aria-label'))).toEqual(['Advancement made: First Steps'])
  })

  it('retains waiting advancements across a language change after five seconds', () => {
    const { publish, shown, switchTo, advance } = observed()
    for (const achievement of [
      'minecraft:story/root', 'minecraft:story/mine_stone', 'minecraft:story/upgrade_tools',
      'minecraft:story/smelt_iron', 'minecraft:story/obtain_armor', 'minecraft:story/lava_bucket',
      'minecraft:story/mine_diamond',
    ] as const) publish(unlocked(achievement))
    advance(5_000)
    const oldSlots = shown().length
    switchTo('en')
    advance(5_000)
    expect(shown().slice(oldSlots).map((slot) => slot.attributes.get('aria-label')))
      .toContain('Advancement made: Diamonds!')
  })

  it('does not duplicate a waiting advancement when the language changes twice', () => {
    const { publish, shown, switchTo, advance } = observed()
    for (const achievement of [
      'minecraft:story/root', 'minecraft:story/mine_stone', 'minecraft:story/upgrade_tools', 'minecraft:story/mine_diamond',
    ] as const) publish(unlocked(achievement))
    switchTo('en')
    switchTo('ja')
    const oldSlots = shown().length - 3
    advance(5_000)
    expect(shown().slice(oldSlots).map((slot) => slot.attributes.get('aria-label')))
      .toEqual(['進捗を達成: ダイヤモンド！'])
    advance(5_000)
    expect(shown().slice(oldSlots)).toHaveLength(0)
  })

  it('keeps the remaining display time when a queued advancement is relabeled', () => {
    const { publish, shown, switchTo, advance } = observed()
    for (const achievement of [
      'minecraft:story/root', 'minecraft:story/mine_stone', 'minecraft:story/upgrade_tools', 'minecraft:story/mine_diamond',
    ] as const) publish(unlocked(achievement))
    advance(5_000)
    advance(2_000)
    const oldSlots = shown().length
    switchTo('en')
    const diamond = shown().slice(oldSlots).find((slot) => slot.attributes.get('aria-label') === 'Advancement made: Diamonds!')
    expect(diamond).toBeDefined()
    advance(2_999)
    expect(diamond?.attributes.has('hidden')).toBe(false)
    advance(1)
    expect(diamond?.attributes.has('hidden')).toBe(true)
  })

  it('keeps a promoted advancement when a notification arrives before the next update', () => {
    const { notifications, publish, shown, switchTo, elapse, advance } = observed()
    for (const achievement of [
      'minecraft:story/root', 'minecraft:story/mine_stone', 'minecraft:story/upgrade_tools', 'minecraft:story/mine_diamond',
    ] as const) publish(unlocked(achievement))
    elapse(5_000)
    notifications.push('spawnSet')
    elapse(2_000)
    const oldSlots = shown().length
    switchTo('en')
    const diamond = shown().slice(oldSlots).find((slot) => slot.attributes.get('aria-label') === 'Advancement made: Diamonds!')
    expect(diamond).toBeDefined()
    advance(2_999)
    expect(diamond?.attributes.has('hidden')).toBe(false)
    advance(1)
    expect(diamond?.attributes.has('hidden')).toBe(true)
  })

  it('preserves the order of multiple waiting advancements across a language change', () => {
    const { publish, shown, switchTo, advance } = observed()
    for (const achievement of [
      'minecraft:story/root', 'minecraft:story/mine_stone', 'minecraft:story/upgrade_tools',
      'minecraft:story/smelt_iron', 'minecraft:story/obtain_armor', 'minecraft:story/mine_diamond',
      'minecraft:story/iron_tools',
    ] as const) publish(unlocked(achievement))
    advance(5_000)
    const oldSlots = shown().length
    switchTo('en')
    expect(shown().slice(oldSlots).map((slot) => slot.attributes.get('aria-label'))).toEqual([
      'Advancement made: Acquire Hardware', 'Advancement made: Suit Up', 'Advancement made: Diamonds!',
    ])
    advance(5_000)
    const labels = shown().slice(oldSlots).map((slot) => slot.attributes.get('aria-label'))
    expect(labels).toEqual([
      "Advancement made: Isn't It Iron Pick",
    ])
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

import { applyUiLanguage, ScreenIndexSchema, type WorldListStorage } from '@nerima-games/mx-ui'
import { Schema } from 'effect'
import { describe, expect, it, vi } from 'vitest'

import { createHostTitleScreens, type HostTitleScreensContext } from '../apps/web/entrypoints/host-title-screens'
import type { ListedWorld } from '../apps/web/world-record'
import { FakeElement } from './helpers/player-ui-runtime-harness'

const noop = (): void => {}

class TitleElement extends FakeElement {
  readonly tag: string
  override readonly removeEventListener = noop
  readonly after = noop

  constructor(tag: string) {
    super()
    this.tag = tag
  }

  override matches(selector: string): boolean {
    return selector.split(',').some((part) => {
      const last = part.trim().split(/[\s>]+/u).at(-1) ?? ''
      return /^[a-z]/u.test(last) ? last === this.tag : super.matches(last)
    })
  }

  appendChild(child: TitleElement): void {
    const siblings = child.parentElement?.children
    siblings?.splice(siblings.indexOf(child), 1)
    this.append(child)
  }

  replaceChildren(): void { this.children.splice(0) }
  removeAttribute(name: string): void { this.attributes.delete(name) }

  toggleAttribute(name: string, on: boolean): void {
    if (on) this.setAttribute(name, '')
    else this.removeAttribute(name)
  }

  all(): ReadonlyArray<TitleElement> {
    return this.children.flatMap((child) => [child as TitleElement, ...(child as TitleElement).all()])
  }

  press(text: string): void {
    const button = this.all().find((element) => element.tag === 'button' && element.textContent === text)
    if (button === undefined) throw new Error(`no button says ${text}`)
    button.dispatch('click', button)
  }
}

const index = Schema.decodeUnknownSync(ScreenIndexSchema)
const usage = (worldBytes: number, persistenceGranted: boolean): WorldListStorage =>
  ({ used: index(950), total: index(1000), worldBytes: index(worldBytes), persistenceGranted })

const world = {
  sessionId: 'w1', name: 'World 1', mode: 'survival', difficulty: 'normal', access: 'ready',
} as unknown as ListedWorld

const openWorldList = (storageUsage: HostTitleScreensContext['storageUsage']) => {
  const parent = new TitleElement('div')
  const removeWorld = vi.fn(async () => {})
  const document = {
    createElement: (tag: string) => new TitleElement(tag),
    addEventListener: vi.fn<(type: string, listener: (event: KeyboardEvent) => void) => void>(),
    removeEventListener: vi.fn(),
  }
  const screens = createHostTitleScreens({
    document, parent, version: '0.0.0-test', worlds: () => [world], language: () => 'ja',
    localize: () => { applyUiLanguage(parent as unknown as HTMLElement, 'ja') },
    removeWorld, storageUsage,
  } as unknown as HostTitleScreensContext)
  parent.press('ワールド一覧')
  const texts = () => parent.all().filter(({ tag }) => tag === 'p').map(({ textContent }) => textContent).join('\n')
  const escape = () => {
    const [, handleKey] = document.addEventListener.mock.calls.at(-1) ?? []
    handleKey?.({ code: 'Escape', preventDefault: noop } as KeyboardEvent)
  }
  return { parent, screens, removeWorld, texts, escape }
}

const deleteWorld = (parent: TitleElement): void => {
  const byTestId = (id: string): TitleElement => {
    const found = parent.all().find((element) => element.attributes.get('data-testid') === id)
    if (found === undefined) throw new Error(`missing ${id}`)
    return found
  }
  parent.press('…')
  parent.press('削除…')
  const name = byTestId('input-S03-confirm-name')
  name.value = 'World 1'
  name.dispatch('input', name)
  const confirm = byTestId('btn-S03-confirm-delete')
  confirm.dispatch('click', confirm)
}

const PERSISTENCE_DENIED = 'ブラウザが容量不足のときにセーブを消す可能性があります。'

describe('the storage under the world list', () => {
  it('tells how full the site is and that the browser may delete saves', async () => {
    const { texts } = openWorldList(async () => usage(400, false))

    await vi.waitFor(() => expect(texts()).toContain('（95%）'))
    expect(texts()).toContain(PERSISTENCE_DENIED)
  })

  it('leaves the warning out once the browser keeps the saves', async () => {
    const { texts } = openWorldList(async () => usage(400, true))

    await vi.waitFor(() => expect(texts()).toContain('（95%）'))
    expect(texts()).not.toContain(PERSISTENCE_DENIED)
  })

  it('shows nothing when the browser does not tell', async () => {
    const storageUsage = vi.fn(async () => undefined)
    const { texts } = openWorldList(storageUsage)

    await vi.waitFor(() => expect(storageUsage).toHaveBeenCalledOnce())
    expect(texts()).not.toContain('保存容量')
  })

  it('measures again after a world was deleted', async () => {
    const storageUsage = vi.fn(async () => usage(7, true)).mockResolvedValueOnce(usage(400, true))
    const { parent, removeWorld, texts } = openWorldList(storageUsage)
    await vi.waitFor(() => expect(texts()).toContain('うちこのゲームのワールド 400'))

    deleteWorld(parent)

    expect(removeWorld).toHaveBeenCalledOnce()
    await vi.waitFor(() => expect(texts()).toContain('うちこのゲームのワールド 7'))
  })

  it.each([
    ['ends', 1], ['starts', 2],
  ] as const)('drops a measurement that %s after the screen was left', async (_when, measurements) => {
    const ends: Array<(storage: WorldListStorage) => void> = []
    let removed: () => void = () => {}
    const { parent, screens, removeWorld, texts } = openWorldList(() => new Promise((resolve) => { ends.push(resolve) }))
    removeWorld.mockReturnValueOnce(new Promise<void>((resolve) => { removed = resolve }))
    if (measurements === 2) deleteWorld(parent)
    screens.dispose()
    removed()

    await vi.waitFor(() => expect(ends).toHaveLength(measurements))
    for (const end of ends) end(usage(400, false))
    await new Promise((resolve) => { setTimeout(resolve, 0) })

    expect(texts()).not.toContain('（95%）')
  })
})

describe('Escape on the title screens', () => {
  it('stays on the screen while the page is leaving for a world', async () => {
    const { parent, texts, escape } = openWorldList(async () => usage(400, true))
    await vi.waitFor(() => expect(texts()).toContain('（95%）'))

    parent.setAttribute('aria-busy', 'true')
    escape()
    expect(texts()).toContain('（95%）')

    parent.removeAttribute('aria-busy')
    escape()
    expect(texts()).not.toContain('（95%）')
  })
})

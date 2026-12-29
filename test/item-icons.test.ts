import { emptyFurnaceState, emptyPlayerStorage, itemStack, SPAWN_VITALS, type ItemStack } from '@nerima-games/mc-sim'
import { resolveItemIcon } from '@nerima-games/mx-ui'
import { Result } from 'effect'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { renderHostHud } from '../apps/web/entrypoints/host-hud'
import { hostHudPresentation } from '../apps/web/hud-presentation'
import { ITEM_ICON_ATLAS_HREF, itemIconResolverAt } from '../apps/web/item-icons'
import type { InventoryMode } from '../apps/web/player-ui-runtime'
import { createPlayerUiRuntimeHarness } from './helpers/player-ui-runtime-harness'

const ATLAS_HREF = 'https://host.test/atlas.png'

// Under Node the module URL is a file: URL, which mx-ui rejects as an image source.
vi.mock('../apps/web/item-icons', async (importOriginal) => {
  const original = await importOriginal<typeof import('../apps/web/item-icons')>()
  return {
    ...original,
    itemDisplayNameOptionsFor: (language: Parameters<typeof original.itemDisplayNameOptionsFor>[0]) => ({
      ...original.itemDisplayNameOptionsFor(language),
      iconResolver: original.itemIconResolverAt('https://host.test/atlas.png'),
    }),
  }
})

type SlotLike = {
  readonly itemId?: string
  readonly itemIcon?: { readonly result: ReturnType<typeof resolveItemIcon> }
}

const iconOf = (slot: SlotLike | undefined) => {
  if (slot?.itemIcon === undefined) throw new Error('the slot carries no item icon')
  return Result.getOrThrow(slot.itemIcon.result)
}

const iconFor = (item: string) => Result.getOrThrow(resolveItemIcon(item, itemIconResolverAt(ATLAS_HREF)))

afterEach(() => vi.unstubAllGlobals())

describe('item icon resolver', () => {
  it('points each item at its own tile of the atlas the host serves', () => {
    const torch = iconFor('torch')
    expect(torch).toMatchObject({
      kind: 'atlas', url: ATLAS_HREF, width: 16, height: 16, atlasWidth: 1536, atlasHeight: 1536,
    })
    expect(iconFor('iron_sword')).not.toEqual(torch)
  })

  it('reports an unregistered item as a failure instead of drawing another tile', () => {
    expect(Result.isFailure(resolveItemIcon('not_an_item', itemIconResolverAt(ATLAS_HREF)))).toBe(true)
  })

  it('resolves the emitted atlas to an absolute URL', () => {
    expect(new URL(ITEM_ICON_ATLAS_HREF).pathname).toMatch(/atlas[^/]*\.png$/u)
  })

  it('pairs the applied language with icons from the emitted atlas', async () => {
    const actual = await vi.importActual<typeof import('../apps/web/item-icons')>('../apps/web/item-icons')
    const options = actual.itemDisplayNameOptionsFor('en')
    expect(options.language).toBe('en')
    if (options.iconResolver === undefined) throw new Error('the options carry no icon resolver')
    expect(Result.getOrThrow(options.iconResolver('torch'))).toMatchObject({ kind: 'atlas', url: actual.ITEM_ICON_ATLAS_HREF })
  })
})

describe('slot icons', () => {
  const stack = (item: Parameters<typeof itemStack>[0], count = 1): ItemStack => Result.getOrThrow(itemStack(item, count))

  it('reach the hotbar', () => {
    const slots = [...emptyPlayerStorage().inventory.slots]
    slots[0] = stack('torch', 8)
    const rendered: Array<unknown> = []
    renderHostHud({
      render: (viewModel) => { rendered.push(viewModel) },
      getVitals: () => SPAWN_VITALS,
      getSelectedHotbarIndex: () => 0,
      getLanguage: () => 'ja',
      getPresentation: () => hostHudPresentation({
        dimension: 'overworld',
        time: { ticks: 0, dayLengthTicks: 24_000 },
        feetPosition: { x: 0, y: 64, z: 0 },
        effects: [],
        vitals: { healthPoints: 20, lastDamageCause: undefined },
      }),
      getActiveEffects: () => [],
      statusEffectsHud: { hidden: false, textContent: '' },
      documentBody: { setAttribute: () => undefined },
    }, { ...emptyPlayerStorage(), inventory: { slots } })

    const hud = rendered[0] as { readonly hotbar: ReadonlyArray<SlotLike> }
    expect(iconOf(hud.hotbar[0])).toEqual(iconFor('torch'))
  })

  const openScreen = (mode: InventoryMode) => {
    const harness = createPlayerUiRuntimeHarness()
    harness.addPlayerStack(0, 'iron_sword', 1)
    harness.state.activeChestContainer = { kind: 'chest', slots: [stack('torch', 2), ...Array.from({ length: 26 }, () => null)] }
    harness.state.furnaceState = { ...Result.getOrThrow(emptyFurnaceState()), input: stack('sand') }
    harness.runtime.setInventoryOpen(true, mode)
    return harness.views
  }
  const slotsOf = (view: { readonly render: unknown }): ReadonlyArray<SlotLike> => {
    const model = vi.mocked(view.render as (model: unknown) => void).mock.lastCall?.[0]
    const found: Array<SlotLike> = []
    const visit = (value: unknown): void => {
      if (typeof value !== 'object' || value === null) return
      if ('itemId' in value && 'itemIcon' in value) found.push(value as SlotLike)
      else Object.values(value).forEach(visit)
    }
    visit(model)
    return found
  }

  it.each([
    ['player', 'inventoryView', 'iron_sword'],
    ['furnace', 'furnaceView', 'sand'],
    ['chest', 'chestView', 'torch'],
    ['chest', 'chestView', 'iron_sword'],
    ['anvil', 'anvilView', 'iron_sword'],
    ['enchanting', 'enchantingView', 'iron_sword'],
  ] as const)('reach the %s screen through %s for %s', (mode, view, item) => {
    const slot = slotsOf(openScreen(mode)[view]).find(({ itemId }) => itemId === item)
    expect(iconOf(slot)).toEqual(iconFor(item))
  })
})

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Effect, Ref, Result } from 'effect'
import { itemStack, StackCount, type ItemType } from '@nerima-games/mc-kernel'
import { BREWING_INGREDIENTS, makeGameplayFrameState, POTION_TYPES, potionItem } from '@nerima-games/mx-gameplay'
import type { BrewingIntent, BrewingScreenModel } from '@nerima-games/mx-ui'

import { createHostDialogState, createHostWorkstations, type HostWorkstationsContext } from '../apps/web/entrypoints/host-workstations'

const screen = vi.hoisted(() => ({
  press: undefined as ((intent: BrewingIntent) => void) | undefined,
  model: undefined as BrewingScreenModel | undefined,
}))

// The brewing screen needs a real DOM; these cases drive its intent and read its model.
vi.mock('@nerima-games/mx-ui', async (importOriginal) => {
  const { Result } = await import('effect')
  return {
    ...await importOriginal<typeof import('@nerima-games/mx-ui')>(),
    applyUiLanguage: () => Result.void,
    createBrewingScreen: (_document: Document, _host: HTMLElement, options: { brewing: { onIntent: (intent: BrewingIntent) => void } }) => {
      screen.press = options.brewing.onIntent
      return {
        render: (model: BrewingScreenModel) => {
          screen.model = model
          return Result.void
        },
      }
    },
  }
})

const element = () => ({
  hidden: false,
  textContent: '',
  className: '',
  dataset: {},
  addEventListener: () => {},
  setAttribute: () => {},
  removeAttribute: () => {},
  replaceChildren: () => {},
  querySelector: () => null,
  querySelectorAll: () => [],
})

const openStand = async (held: ItemType | undefined, bottleItem?: string) => {
  const gameplayState = await Effect.runPromise(makeGameplayFrameState)
  const dialogs = createHostDialogState()
  vi.stubGlobal('document', { pointerLockElement: null, body: element(), createElement: element })
  const state = {
    inventoryOpen: dialogs.inventoryOpen,
    tradeOpen: dialogs.tradeOpen,
    brewingOpen: dialogs.brewingOpen,
    brewingStatus: '',
    activeBrewingStandAt: undefined,
    nextItemUseRequestId: 0,
    selectedHotbarIndex: 0,
  }
  const setPendingBrewingUse = vi.fn()
  const workstation = createHostWorkstations({
    tradeParent: element(),
    brewingParent: element(),
    canvas: {},
    state,
    gameplayState,
    deferToFrameBoundary: (work: () => void) => work(),
    playerIsDead: () => false,
    getBrewingProtocolFailure: () => undefined,
    readBrewing: () => ({
      fuel: undefined,
      fuelCharges: 0,
      bottles: [bottleItem === undefined ? undefined : { item: bottleItem, count: 1 }, undefined, undefined],
      ingredient: undefined,
      brewProgressSecs: 0,
    }),
    isMultiplayer: () => false,
    getLanguage: () => 'en',
    inventory: {
      snapshot: Effect.succeed({ slots: held === undefined ? [] : [Result.getOrThrow(itemStack(held, StackCount(1)))] }),
    },
    setPendingBrewingUse,
    renderPlayerUi: () => {},
    renderCrosshair: () => {},
    syncTouchControls: () => {},
  } as unknown as HostWorkstationsContext)
  workstation.setBrewingOpen(true)
  return { gameplayState, setPendingBrewingUse }
}

const insert = async (held: ItemType) => {
  const stand = await openStand(held)
  screen.press?.({ _tag: 'InsertSelectedItem' })
  return Effect.runPromise(Ref.get(stand.gameplayState.pendingItemUses))
}

afterEach(() => {
  vi.unstubAllGlobals()
  screen.press = undefined
  screen.model = undefined
})

describe('brewing stand items', () => {
  it.each(BREWING_INGREDIENTS)('inserts %s as an ingredient', async (ingredient) => {
    expect(await insert(ingredient)).toEqual([{ action: 'InsertBrewingIngredient', requestId: 'brewing-1', ingredient }])
  })

  it.each(POTION_TYPES)('inserts the %s potion back as a bottle', async (potion) => {
    expect(await insert(potionItem[potion])).toEqual([
      { action: 'InsertBrewingBottle', requestId: 'brewing-1', bottleIndex: 0, bottle: { potion } },
    ])
  })

  it.each(POTION_TYPES)('draws the %s potion in its own colour', async (potion) => {
    await openStand(undefined, 'water_bottle')
    const water = screen.model?.bottleDetails?.[0]?.color
    await openStand(undefined, potionItem[potion])
    expect(water).toBeDefined()
    expect(screen.model?.bottleDetails?.[0]?.color).not.toBe(water)
  })
})

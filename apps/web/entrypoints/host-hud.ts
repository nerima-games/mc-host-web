import {
  applyUiLanguage, createAnvilScreen, createCaptionView, createChestStorageContainerView, createChestStorageMachineView, createCraftingTableView,
  createEnchantingTableScreen, createCrosshairView, createFurnaceScreen, createHudView, type HudPresentationSnapshot, type UiLanguage,
} from '@nerima-games/mx-ui'
import { addExperience as addVitalsExperience, ExperienceDelta } from '@nerima-games/mc-sim'
import { Effect, Result } from 'effect'
import { createCreativeInventoryScreen } from '../creative-inventory-screen'
import { itemDisplayNameOptionsFor } from '../item-icons'
import type { OwnerBackedVitals } from '../owner-backed-services'
import { createPlayerInventoryScreen } from '../player-inventory-screen'
import { renderPlayerHud, type H4aCrosshairContext, type H4aHudContext } from '../player-ui-h4a'
import type { InventoryMode, PlayerUiRuntimeContext } from '../player-ui-runtime'
import type { createHostInputState } from './host-input'
import { setHostBrewingDialogAttributes, setHostTradeDialogAttributes, type createHostDialogState } from './host-workstations'

type HostHudContext = {
  readonly render: H4aHudContext['render']
  readonly getVitals: () => ReturnType<H4aHudContext['getHudInput']>[0]
  readonly getSelectedHotbarIndex: () => number
  readonly getLanguage: () => UiLanguage
  readonly getPresentation: () => HudPresentationSnapshot
  readonly getActiveEffects: H4aHudContext['getActiveEffects']
  readonly statusEffectsHud: H4aHudContext['statusEffectsHud']
  readonly documentBody: H4aHudContext['documentBody']
}

export const createHostCrosshairContext = (context: {
  readonly crosshair: H4aCrosshairContext['crosshair']
  readonly getPaused: () => boolean
  readonly dialogs: Pick<ReturnType<typeof createHostDialogState>, 'inventoryOpen' | 'tradeOpen' | 'brewingOpen'>
  readonly input: Pick<ReturnType<typeof createHostInputState>, 'miningProgress' | 'lastMeleeHitAtSecs'>
}): H4aCrosshairContext => ({
  crosshair: context.crosshair,
  getPaused: context.getPaused,
  inventoryOpen: context.dialogs.inventoryOpen,
  tradeOpen: context.dialogs.tradeOpen,
  brewingOpen: context.dialogs.brewingOpen,
  getMiningProgress: context.input.miningProgress.get,
  getLastHitAtSecs: context.input.lastMeleeHitAtSecs.get,
})

export const renderHostHud = (
  context: HostHudContext,
  storage: Parameters<PlayerUiRuntimeContext['renderHud']>[0],
): void => renderPlayerHud({
  render: context.render,
  getHudInput: () => [
    context.getVitals(),
    storage.inventory.slots.slice(0, 9).map((slot, slotIndex) => {
      const durability = storage.inventoryDurability[slotIndex] ?? null
      return slot === undefined ? undefined : durability === null ? slot : { ...slot, durability }
    }),
    {
      selectedHotbarSlot: context.getSelectedHotbarIndex(),
      itemDisplayNameOptions: itemDisplayNameOptionsFor(context.getLanguage()),
      presentation: context.getPresentation(),
      // Names the health and hunger rows with their current values.
      showVitalValues: true,
    },
  ],
  getActiveEffects: context.getActiveEffects,
  statusEffectsHud: context.statusEffectsHud,
  documentBody: context.documentBody,
})

export const restoreHostVitalsAtExperience = (
  vitals: OwnerBackedVitals,
  totalExperience: Parameters<PlayerUiRuntimeContext['restoreVitalsAtExperience']>[0],
): ReturnType<PlayerUiRuntimeContext['restoreVitalsAtExperience']> => {
  const snapshot = Effect.runSync(vitals.snapshot)
  return Result.map(
    ExperienceDelta.result(totalExperience - snapshot.totalExperience),
    (delta) => Effect.runSync(vitals.restore(addVitalsExperience(snapshot, delta))),
  )
}

/** mx-ui marks its hidden offer list as the arrow-key targets and leaves the visible offer buttons unmarked. */
const moveOfferFocusGroup = (host: HTMLElement): void => {
  const hiddenOffers = host.querySelector<HTMLElement>('[data-mx-ui="enchanting-offers"]')
  if (hiddenOffers === null) return
  for (const button of host.querySelectorAll('[data-mx-ui="enchanting-screen-offer"]')) {
    const id = button.getAttribute('data-operation-target')
    const marked = hiddenOffers.querySelector(`[data-operation-target="${String(id)}"]`)
    for (const name of ['data-focus-group', 'data-focus-index', 'data-focus-columns']) {
      const value = marked?.getAttribute(name)
      if (value != null) button.setAttribute(name, value)
    }
  }
  hiddenOffers.hidden = true
}

export const createHostScreenViews = (context: {
  readonly hudParent: HTMLElement
  readonly inventoryParent: HTMLElement
  readonly tradeParent: HTMLElement
  readonly brewingParent: HTMLElement
  readonly captionsParent: HTMLElement
  readonly motion: 'full' | 'reduced'
  readonly onRespawn: () => void
  readonly onSaveQuit: () => void
  readonly onCloseScreen: () => void
  readonly onPlaceRecipe: (operation: import('@nerima-games/mx-ui').RecipePlacementOperation) => void
  readonly creativeActions: Parameters<typeof createCreativeInventoryScreen>[1]
  readonly getLanguage: () => UiLanguage
}): {
  readonly hud: ReturnType<typeof createHudView>
  readonly inventoryView: ReturnType<typeof createPlayerInventoryScreen>
  readonly creativeView: ReturnType<typeof createCreativeInventoryScreen>
  readonly craftingTableView: ReturnType<typeof createCraftingTableView>
  readonly furnaceView: ReturnType<typeof createFurnaceScreen>
  readonly mountScreen: PlayerUiRuntimeContext['mountScreen']
  readonly chestView: ReturnType<typeof createChestStorageContainerView>
  readonly machineView: ReturnType<typeof createChestStorageMachineView>
  readonly anvilView: ReturnType<typeof createAnvilScreen>
  readonly enchantingView: ReturnType<typeof createEnchantingTableScreen>
  readonly crosshair: ReturnType<typeof createCrosshairView>
  readonly captionView: ReturnType<typeof createCaptionView>
  readonly statusEffectsHud: HTMLElement
  readonly swimmingHud: HTMLElement
  readonly projectileHud: HTMLElement
} => {
  const { hudParent, inventoryParent, tradeParent, brewingParent, captionsParent, onRespawn, onSaveQuit, onCloseScreen, creativeActions, getLanguage, motion } = context
  // mx-ui builds the Respawn button disabled unless the host passes `onRespawn`.
  const hud = createHudView(document, hudParent, motion, {
    onRespawn,
    onSaveQuit,
    onCopyCoordinates: (coordinates) => {
      // `navigator.clipboard` is missing outside a secure context, so the access itself can throw.
      void Promise.resolve().then(() => navigator.clipboard.writeText(coordinates)).catch((error: unknown) => {
        console.warn('[mc-compose] the death coordinates could not be copied', error)
      })
    },
  })
  const screenHost = (): HTMLElement => document.createElement('div')
  const screenHosts: Readonly<Record<InventoryMode | 'machine', HTMLElement>> = {
    player: screenHost(),
    creative: screenHost(),
    craftingTable: screenHost(),
    furnace: screenHost(),
    chest: screenHost(),
    machine: screenHost(),
    anvil: screenHost(),
    enchanting: screenHost(),
  }
  // The input layer reads keys on the window, so typing in a text field would close the screen.
  for (const host of [screenHosts.creative, screenHosts.craftingTable, screenHosts.anvil]) {
    host.addEventListener('keydown', (event) => {
      if (event.target instanceof HTMLInputElement && event.key !== 'Escape' && event.key !== 'Tab') event.stopPropagation()
    })
  }
  const inventoryView = createPlayerInventoryScreen(screenHosts.player, onCloseScreen, context.onPlaceRecipe)
  const creativeView = createCreativeInventoryScreen(screenHosts.creative, creativeActions)
  const craftingTableView = createCraftingTableView(document, screenHosts.craftingTable, { onClose: onCloseScreen, recipes: { onPlaceRecipe: context.onPlaceRecipe } })
  const furnaceView = createFurnaceScreen(document, screenHosts.furnace, { furnace: { onClose: onCloseScreen } })
  const chestView = createChestStorageContainerView(document, screenHosts.chest)
  const machineView = createChestStorageMachineView(document, screenHosts.machine)
  const anvilView = createAnvilScreen(document, screenHosts.anvil, { anvil: { onClose: onCloseScreen } })
  // The offers are clicked through the inventory listeners; without an action here mx-ui keeps them disabled.
  const enchantingView = createEnchantingTableScreen(document, screenHosts.enchanting, {
    enchanting: { onActivate: () => {}, onClose: onCloseScreen },
  })
  moveOfferFocusGroup(screenHosts.enchanting)
  // A detached view misses `applyUiLanguage(document.body, ...)`, so mounting re-applies the current language.
  const mountScreen: PlayerUiRuntimeContext['mountScreen'] = (screen) => {
    const host = screenHosts[screen]
    if (host.parentElement === inventoryParent) return
    inventoryParent.replaceChildren(host)
    Result.getOrThrow(applyUiLanguage(host, getLanguage()))
  }
  const crosshair = createCrosshairView(document, hudParent, motion)
  const captionView = createCaptionView(document, captionsParent, motion)
  // role="status" is atomic by default, which would re-read every line for each new caption.
  captionView.root.setAttribute('aria-atomic', 'false')
  const statusEffectsHud = document.createElement('div')
  statusEffectsHud.id = 'status-effects-hud'
  statusEffectsHud.dataset['testid'] = 'status-effects'
  hudParent.append(statusEffectsHud)
  const swimmingHud = document.createElement('div')
  swimmingHud.id = 'swimming-hud'
  swimmingHud.dataset['testid'] = 'swimming'
  swimmingHud.hidden = true
  hudParent.append(swimmingHud)
  const projectileHud = document.createElement('div')
  projectileHud.id = 'projectile-hud'
  projectileHud.dataset['testid'] = 'projectiles'
  hudParent.append(projectileHud)

  inventoryParent.setAttribute('role', 'dialog')
  inventoryParent.setAttribute('aria-label', 'Inventory')
  inventoryParent.setAttribute('aria-hidden', 'true')
  document.body.setAttribute('data-inventory-open', 'false')
  tradeParent.setAttribute('role', 'dialog')
  tradeParent.setAttribute('aria-label', 'Villager trading')
  setHostTradeDialogAttributes(tradeParent, false)
  brewingParent.setAttribute('role', 'dialog')
  brewingParent.setAttribute('aria-label', 'Brewing stand')
  setHostBrewingDialogAttributes(brewingParent, false)

  return { hud, inventoryView, creativeView, craftingTableView, furnaceView, mountScreen, chestView, machineView, anvilView, enchantingView, crosshair, captionView, statusEffectsHud, swimmingHud, projectileHud }
}

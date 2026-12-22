import {
  createAnvilView, createChestStorageView, createEnchantingTableView, createCaptionView, createCrosshairView, createFurnaceView, createHudView, createInventoryView,
  defaultItemDisplayNameResolver, type HudPresentationSnapshot, type UiLanguage,
} from '@nerima-games/mx-ui'
import { addExperience as addVitalsExperience, ExperienceDelta } from '@nerima-games/mc-sim'
import { Effect, Result } from 'effect'
import type { OwnerBackedVitals } from '../owner-backed-services'
import { renderPlayerHud, type H4aCrosshairContext, type H4aHudContext } from '../player-ui-h4a'
import type { PlayerUiRuntimeContext } from '../player-ui-runtime'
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
      itemDisplayNameOptions: { language: context.getLanguage(), resolver: defaultItemDisplayNameResolver },
      presentation: context.getPresentation(),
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

export const createHostScreenViews = (context: {
  readonly hudParent: HTMLElement
  readonly inventoryParent: HTMLElement
  readonly tradeParent: HTMLElement
  readonly brewingParent: HTMLElement
  readonly captionsParent: HTMLElement
  readonly motion: 'full' | 'reduced'
  readonly onRespawn: () => void
}): {
  readonly hud: ReturnType<typeof createHudView>
  readonly inventoryView: ReturnType<typeof createInventoryView>
  readonly furnaceView: ReturnType<typeof createFurnaceView>
  readonly chestView: ReturnType<typeof createChestStorageView>
  readonly anvilView: ReturnType<typeof createAnvilView>
  readonly enchantingView: ReturnType<typeof createEnchantingTableView>
  readonly crosshair: ReturnType<typeof createCrosshairView>
  readonly captionView: ReturnType<typeof createCaptionView>
  readonly statusEffectsHud: HTMLElement
  readonly swimmingHud: HTMLElement
  readonly projectileHud: HTMLElement
  readonly sleepHud: HTMLElement
} => {
  const { hudParent, inventoryParent, tradeParent, brewingParent, captionsParent, onRespawn, motion } = context
  // mx-ui builds the Respawn button disabled unless the host passes `onRespawn`.
  const hud = createHudView(document, hudParent, motion, {
    onRespawn,
  })
  const inventoryView = createInventoryView(document, inventoryParent)
  const furnaceView = createFurnaceView(document, inventoryParent)
  const chestView = createChestStorageView(document, inventoryParent)
  const anvilView = createAnvilView(document, inventoryParent)
  const enchantingView = createEnchantingTableView(document, inventoryParent)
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
  const sleepHud = document.createElement('div')
  sleepHud.id = 'sleep-hud'
  sleepHud.dataset['testid'] = 'sleep'
  sleepHud.hidden = true
  hudParent.append(sleepHud)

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

  return { hud, inventoryView, furnaceView, chestView, anvilView, enchantingView, crosshair, captionView, statusEffectsHud, swimmingHud, projectileHud, sleepHud }
}

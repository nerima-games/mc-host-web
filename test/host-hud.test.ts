import { emptyPlayerStorage, itemStack, type Vitals } from '@nerima-games/mc-sim'
import { type UiLanguage } from '@nerima-games/mx-ui'
import { Result } from 'effect'
import { describe, expect, it } from 'vitest'
import { createHostCrosshairContext, renderHostHud } from '../apps/web/entrypoints/host-hud'
import { createHostInputState } from '../apps/web/entrypoints/host-input'
import { createHostDialogState } from '../apps/web/entrypoints/host-workstations'
import { hostHudPresentation } from '../apps/web/hud-presentation'

const vitals = {
  healthPoints: 20,
  maxHealthPoints: 20,
  hungerPoints: 20,
  maxHungerPoints: 20,
  saturation: 5,
  exhaustion: 0,
  foodTimerSecs: 0,
  totalExperience: 0,
  lastDamageCause: undefined,
} as unknown as Vitals

const presentation = hostHudPresentation({
  dimension: 'overworld',
  time: { ticks: 0, dayLengthTicks: 24000 },
  feetPosition: { x: 1, y: 64, z: 2 },
  effects: [],
  vitals: { healthPoints: 20, lastDamageCause: undefined },
})

type RenderedHud = {
  readonly hotbar: ReadonlyArray<unknown>
  readonly presentation?: { readonly timeLabel?: string; readonly coordinates?: string }
  readonly vitals?: { readonly healthPoints: number; readonly hungerPoints: number }
}

const render = (language: UiLanguage): RenderedHud => {
  const slots = [...emptyPlayerStorage().inventory.slots]
  slots[0] = Result.getOrThrow(itemStack('wooden_pickaxe', 1))
  const rendered: Array<RenderedHud> = []
  renderHostHud({
    render: (viewModel) => { rendered.push(viewModel as unknown as RenderedHud) },
    getVitals: () => vitals as never,
    getSelectedHotbarIndex: () => 0,
    getLanguage: () => language,
    getPresentation: () => presentation,
    getActiveEffects: () => [],
    statusEffectsHud: { hidden: false, textContent: '' },
    documentBody: { setAttribute: () => undefined },
  }, { ...emptyPlayerStorage(), inventory: { slots } })
  return rendered[0] as RenderedHud
}

describe('renderHostHud', () => {
  it('names the held item in the language the host applied', () => {
    expect(JSON.stringify(render('ja').hotbar[0])).toContain('木のつるはし')
    expect(JSON.stringify(render('en').hotbar[0])).toContain('Wooden Pickaxe')
  })

  it('passes the host presentation through to the HUD view model', () => {
    const view = render('ja').presentation
    expect(view?.timeLabel).toBe('hud.time.night')
    expect(view?.coordinates).toBe('1.0 / 64.0 / 2.0')
  })

  it('passes the health and hunger values the HUD rows are named with', () => {
    expect(render('ja').vitals).toEqual({ healthPoints: 20, maxHealthPoints: 20, hungerPoints: 20, maxHungerPoints: 20 })
  })
})

describe('createHostCrosshairContext', () => {
  it('reads the melee hit time and mining progress from the shared input state on every call', () => {
    const input = createHostInputState()
    const context = createHostCrosshairContext({
      crosshair: { render: () => undefined },
      getPaused: () => false,
      dialogs: createHostDialogState(),
      input,
    })
    expect(context.getLastHitAtSecs()).toBeUndefined()
    input.lastMeleeHitAtSecs.set(12.5)
    expect(context.getLastHitAtSecs()).toBe(12.5)
    expect(context.getMiningProgress()).toBeNull()
    const progress = { sentinel: true } as unknown as NonNullable<ReturnType<typeof input.miningProgress.get>>
    input.miningProgress.set(progress)
    expect(context.getMiningProgress()).toBe(progress)
  })

  it('shares the dialog flags and the pause predicate', () => {
    const dialogs = createHostDialogState()
    let paused = false
    const context = createHostCrosshairContext({
      crosshair: { render: () => undefined },
      getPaused: () => paused,
      dialogs,
      input: createHostInputState(),
    })
    expect(context.inventoryOpen).toBe(dialogs.inventoryOpen)
    expect(context.tradeOpen).toBe(dialogs.tradeOpen)
    expect(context.brewingOpen).toBe(dialogs.brewingOpen)
    paused = true
    expect(context.getPaused()).toBe(true)
  })
})

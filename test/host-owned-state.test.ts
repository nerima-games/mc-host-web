import { afterEach, describe, expect, it, vi } from 'vitest'
import { Effect } from 'effect'

import { createHostInputState, createHostMouseDown, installHostTouchLook } from '../apps/web/entrypoints/host-input'
import { clearHostPauseInput } from '../apps/web/entrypoints/host-pause'
import { createHostDialogState, createHostWorkstations, type HostWorkstationsContext } from '../apps/web/entrypoints/host-workstations'
import { EMPTY_NATIVE_INPUT_QUEUE } from '../apps/web/native-input-queue'
import { TOUCH_LOOK_CONTROLLER_IDLE } from '../apps/web/touch-input'
import { createPointerStateController } from '../apps/web/pointer-state'
import { createCanvasPointerLockClick } from '../apps/web/canvas-pointer-lock'

// The brewing screen needs a real DOM; this file only observes the dialog state around it.
vi.mock('@nerima-games/mx-ui', async (importOriginal) => {
  const { Result } = await import('effect')
  return {
    ...await importOriginal<typeof import('@nerima-games/mx-ui')>(),
    applyUiLanguage: () => Result.void,
    createBrewingScreen: () => ({ render: () => Result.void }),
  }
})

class ElementStub {
  hidden = false
  inert = false
  textContent = ''
  className = ''
  type = ''
  disabled = false
  dataset: Record<string, string> = {}
  listeners = new Map<string, (event: TouchEvent) => void>()

  addEventListener(type: string, listener: (event: TouchEvent) => void): void { this.listeners.set(type, listener) }
  readonly attributes = new Map<string, string>()
  children: ElementStub[] = []
  setAttribute(name: string, value: string): void { this.attributes.set(name, value) }
  replaceChildren(...children: ElementStub[]): void { this.children = children }
  querySelector(selector: string): ElementStub | null {
    return this.children.find((child) => selector === `.${child.className}`) ?? null
  }
}

afterEach(() => vi.unstubAllGlobals())

describe('host-owned state', () => {
  it('queues a later canvas click only after its lock request is refused', () => {
    const input = createHostInputState()
    const canvas = {
      getBoundingClientRect: () => ({ left: 0, right: 100, top: 0, bottom: 100 }),
      setAttribute: vi.fn(),
      requestPointerLock: () => { throw new Error('refused') },
    } as unknown as HTMLCanvasElement
    const documentStub = { pointerLockElement: null }
    vi.stubGlobal('document', documentStub)
    const pointer = createPointerStateController(() => () => undefined)
    const nativeMouse = createHostMouseDown(canvas, input.nativeInputQueue.get, input.nativeInputQueue.set, pointer)
    const click = createCanvasPointerLockClick({
      canvas, document: documentStub, pointer, beginCaptureClick: nativeMouse.beginCaptureClick,
      uiModalOpen: () => false, unlockAudio: () => undefined,
    })
    const press = () => {
      nativeMouse.mouseDown({ target: canvas, clientX: 20, clientY: 20, button: 0 } as unknown as MouseEvent)
      click({ isTrusted: true })
    }

    press()
    expect(input.nativeInputQueue.get()).toEqual(EMPTY_NATIVE_INPUT_QUEUE)
    press()
    expect(input.nativeInputQueue.get()).toEqual({ attack: 1, use: 0 })
  })

  it('keeps reacquisition clicks out of the queue after a lock and a refusal', () => {
    const input = createHostInputState()
    const canvas = { getBoundingClientRect: () => ({ left: 0, right: 100, top: 0, bottom: 100 }) } as HTMLCanvasElement
    const documentStub = { pointerLockElement: null as HTMLCanvasElement | null }
    vi.stubGlobal('document', documentStub)
    const pointer = createPointerStateController(() => () => undefined)
    const nativeMouse = createHostMouseDown(canvas, input.nativeInputQueue.get, input.nativeInputQueue.set, pointer)
    const press = () => {
      const event = { target: canvas, clientX: 20, clientY: 20, button: 0 } as unknown as MouseEvent
      nativeMouse.mouseDown(event)
      nativeMouse.beginCaptureClick()
    }

    press()
    expect(input.nativeInputQueue.get()).toEqual(EMPTY_NATIVE_INPUT_QUEUE)
    documentStub.pointerLockElement = canvas
    pointer.send({ _tag: 'LockChanged', locked: true })
    documentStub.pointerLockElement = null
    pointer.send({ _tag: 'LockChanged', locked: false })
    press()
    pointer.send({ _tag: 'RequestLock' })
    pointer.send({ _tag: 'LockError' })
    press()
    expect(input.nativeInputQueue.get()).toEqual(EMPTY_NATIVE_INPUT_QUEUE)
  })

  it('accepts later canvas presses after refusal when lock has never succeeded', () => {
    const input = createHostInputState()
    const canvas = { getBoundingClientRect: () => ({ left: 0, right: 100, top: 0, bottom: 100 }) } as HTMLCanvasElement
    vi.stubGlobal('document', { pointerLockElement: null })
    const pointer = createPointerStateController(() => () => undefined)
    const nativeMouse = createHostMouseDown(canvas, input.nativeInputQueue.get, input.nativeInputQueue.set, pointer)
    const press = (button: number, clientX = 20) => {
      const event = { target: canvas, clientX, clientY: 20, button } as unknown as MouseEvent
      nativeMouse.mouseDown(event)
      if (button === 0 && clientX <= 100) nativeMouse.beginCaptureClick()
    }

    press(0)
    expect(input.nativeInputQueue.get()).toEqual(EMPTY_NATIVE_INPUT_QUEUE)
    pointer.send({ _tag: 'RequestLock' })
    pointer.send({ _tag: 'LockError' })
    press(0, 101)
    expect(input.nativeInputQueue.get()).toEqual(EMPTY_NATIVE_INPUT_QUEUE)
    press(0)
    pointer.send({ _tag: 'RequestLock' })
    pointer.send({ _tag: 'LockError' })
    press(2)
    expect(input.nativeInputQueue.get()).toEqual({ attack: 1, use: 1 })
  })

  it('does not apply a later click when lock succeeds after an initial refusal', () => {
    const input = createHostInputState()
    const canvas = { getBoundingClientRect: () => ({ left: 0, right: 100, top: 0, bottom: 100 }) } as HTMLCanvasElement
    const documentStub = { pointerLockElement: null as HTMLCanvasElement | null }
    vi.stubGlobal('document', documentStub)
    const pointer = createPointerStateController(() => () => undefined)
    const nativeMouse = createHostMouseDown(canvas, input.nativeInputQueue.get, input.nativeInputQueue.set, pointer)
    const press = () => {
      const event = { target: canvas, clientX: 20, clientY: 20, button: 0 } as unknown as MouseEvent
      nativeMouse.mouseDown(event)
      nativeMouse.beginCaptureClick()
    }

    press()
    pointer.send({ _tag: 'RequestLock' })
    pointer.send({ _tag: 'LockError' })
    press()
    pointer.send({ _tag: 'RequestLock' })
    documentStub.pointerLockElement = canvas
    pointer.send({ _tag: 'LockChanged', locked: true })
    expect(input.nativeInputQueue.get()).toEqual(EMPTY_NATIVE_INPUT_QUEUE)
  })

  it('does not queue the mouse press that captures the pointer', () => {
    const input = createHostInputState()
    const canvas = { getBoundingClientRect: () => ({ left: 0, right: 100, top: 0, bottom: 100 }) } as HTMLCanvasElement
    vi.stubGlobal('document', { pointerLockElement: null })
    const mouseDown = createHostMouseDown(canvas, input.nativeInputQueue.get, input.nativeInputQueue.set, createPointerStateController(() => () => undefined)).mouseDown

    mouseDown({ target: canvas, clientX: 20, clientY: 20, button: 0 } as unknown as MouseEvent)
    mouseDown({ target: canvas, clientX: 20, clientY: 20, button: 2 } as unknown as MouseEvent)
    expect(input.nativeInputQueue.get()).toEqual(EMPTY_NATIVE_INPUT_QUEUE)
  })

  it('stops handling touch events after the session is disposed', () => {
    const input = createHostInputState()
    const surface = new EventTarget()
    const dispose = installHostTouchLook(surface as HTMLElement, input.touchLook.get, input.touchLook.set)
    const touch = { identifier: 7, clientX: 10, clientY: 20 }
    const event = Object.assign(new Event('touchstart', { cancelable: true }), { changedTouches: { item: () => touch } })
    dispose()
    surface.dispatchEvent(event)
    expect(input.touchLook.get()).toEqual(TOUCH_LOOK_CONTROLLER_IDLE)
    expect(event.defaultPrevented).toBe(false)
  })

  it('shares touch and mouse input with the pause reset', () => {
    const input = createHostInputState()
    const surface = new ElementStub()
    const canvas = { getBoundingClientRect: () => ({ left: 0, right: 100, top: 0, bottom: 100 }) } as HTMLCanvasElement
    vi.stubGlobal('document', { pointerLockElement: canvas })
    installHostTouchLook(surface as unknown as HTMLElement, input.touchLook.get, input.touchLook.set)
    const touch = { identifier: 7, clientX: 10, clientY: 20 }
    surface.listeners.get('touchstart')?.({
      changedTouches: { item: () => touch },
      preventDefault: () => {},
    } as unknown as TouchEvent)
    const mouseDown = createHostMouseDown(canvas, input.nativeInputQueue.get, input.nativeInputQueue.set, createPointerStateController(() => () => undefined)).mouseDown
    mouseDown({ target: canvas, clientX: 20, clientY: 20, button: 0 } as unknown as MouseEvent)

    expect(input.touchLook.get().activeIdentifier).toBe(7)
    expect(input.nativeInputQueue.get().attack).toBe(1)

    const clearHeld = vi.fn()
    const inputCleared = vi.fn()
    clearHostPauseInput(
      { clearHeld: Effect.sync(clearHeld) },
      { inputCleared: Effect.sync(inputCleared) },
      input.nativeInputQueue,
      input.touchLook,
    )
    expect(clearHeld).toHaveBeenCalledOnce()
    expect(inputCleared).toHaveBeenCalledOnce()
    expect(input.nativeInputQueue.get()).toEqual(EMPTY_NATIVE_INPUT_QUEUE)
    expect(input.touchLook.get()).toEqual(TOUCH_LOOK_CONTROLLER_IDLE)
  })

  it('only queues mouse presses targeting the game canvas, including while pointer locked', () => {
    const input = createHostInputState()
    const canvas = { getBoundingClientRect: () => ({ left: 0, right: 100, top: 0, bottom: 100 }) } as HTMLCanvasElement
    const overlay = {} as HTMLElement
    const documentStub = { pointerLockElement: null as HTMLCanvasElement | null }
    vi.stubGlobal('document', documentStub)
    const mouseDown = createHostMouseDown(canvas, input.nativeInputQueue.get, input.nativeInputQueue.set, createPointerStateController(() => () => undefined)).mouseDown

    mouseDown({ target: overlay, clientX: 20, clientY: 20, button: 0 } as unknown as MouseEvent)
    expect(input.nativeInputQueue.get()).toEqual(EMPTY_NATIVE_INPUT_QUEUE)
    documentStub.pointerLockElement = canvas
    mouseDown({ target: overlay, clientX: 20, clientY: 20, button: 0 } as unknown as MouseEvent)
    expect(input.nativeInputQueue.get()).toEqual(EMPTY_NATIVE_INPUT_QUEUE)
    mouseDown({ target: canvas, clientX: 20, clientY: 20, button: 0 } as unknown as MouseEvent)
    expect(input.nativeInputQueue.get().attack).toBe(1)
    mouseDown({ target: canvas, clientX: 20, clientY: 20, button: 2 } as unknown as MouseEvent)
    expect(input.nativeInputQueue.get().use).toBe(1)
  })

  it('shares dialog state when the workstation switches from trade to brewing', () => {
    const dialogs = createHostDialogState()
    const trade = new ElementStub()
    const brewing = new ElementStub()
    const canvas = {} as HTMLCanvasElement
    vi.stubGlobal('document', { pointerLockElement: null, body: new ElementStub(), createElement: () => new ElementStub() })
    const state = {
      inventoryOpen: dialogs.inventoryOpen,
      tradeOpen: dialogs.tradeOpen,
      brewingOpen: dialogs.brewingOpen,
      activeVillagerId: undefined as string | undefined,
      tradeStatus: '',
      brewingStatus: '',
      activeBrewingStandAt: undefined,
      nextItemUseRequestId: 0,
      selectedHotbarIndex: 0,
      multiplayerHandshakeComplete: false,
    }
    const context = {
      tradeParent: trade,
      brewingParent: brewing,
      canvas,
      state,
      playerIsDead: () => false,
      readVillagerTrades: () => ({ villagers: [] }),
      getBrewingProtocolFailure: () => undefined,
      readBrewing: () => ({ fuel: undefined, fuelCharges: 0, bottles: [], ingredient: undefined, brewProgressSecs: 0 }),
      isMultiplayer: () => false,
      getLanguage: () => 'ja',
      inventory: { snapshot: Effect.succeed({ slots: [] }) },
      setInventoryOpen: (open: boolean) => dialogs.inventoryOpen.set(open),
      renderCrosshair: () => {},
      syncTouchControls: () => {},
    } as unknown as HostWorkstationsContext
    const workstation = createHostWorkstations(context)
    dialogs.inventoryOpen.set(true)
    workstation.setTradeOpen(true, 'villager')
    expect(dialogs.tradeOpen.get()).toBe(true)

    workstation.setBrewingOpen(true)
    expect(dialogs.inventoryOpen.get()).toBe(false)
    expect(dialogs.tradeOpen.get()).toBe(false)
    expect(dialogs.brewingOpen.get()).toBe(true)
    expect(trade.hidden).toBe(true)
    expect(brewing.hidden).toBe(false)
  })
})

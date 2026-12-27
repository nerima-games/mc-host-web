import { describe, expect, it, vi } from 'vitest'
import { createCanvasPointerLockClick } from '../apps/web/canvas-pointer-lock'
import { createPointerStateController } from '../apps/web/pointer-state'

const setup = (overrides: { readonly request?: () => unknown; readonly modalOpen?: boolean; readonly locked?: boolean } = {}) => {
  const canvas = {
    requestPointerLock: vi.fn(overrides.request ?? (() => undefined)),
    setAttribute: vi.fn(),
  }
  const document: { pointerLockElement: unknown } = { pointerLockElement: overrides.locked === true ? canvas : null }
  const unlockAudio = vi.fn()
  const pointer = createPointerStateController(() => () => undefined)
  const click = createCanvasPointerLockClick({
    canvas: canvas as unknown as HTMLCanvasElement,
    document,
    pointer,
    uiModalOpen: () => overrides.modalOpen === true,
    unlockAudio,
    beginCaptureClick: () => undefined,
  })
  return { canvas, document, pointer, unlockAudio, click }
}

describe('createCanvasPointerLockClick', () => {
  it('requests the lock and enters Requesting', () => {
    const { canvas, pointer, click } = setup()
    click({ isTrusted: true })
    expect(canvas.requestPointerLock).toHaveBeenCalledOnce()
    expect(pointer.get()).toBe('Requesting')
  })

  it.each([
    ['is Locked as soon as the browser grants it, before the change event', true, 'Locked'],
    ['stays Requesting when the lock is gone by the time the request resolves', false, 'Requesting'],
  ] as const)('%s', async (_name, held, expected) => {
    const { canvas, document, pointer, click } = setup({ request: () => Promise.resolve() })
    click({ isTrusted: true })
    if (held) document.pointerLockElement = canvas
    await Promise.resolve()
    expect(pointer.get()).toBe(expected)
  })

  it('enters Cooldown and marks the canvas when the request throws', () => {
    const { canvas, pointer, click } = setup({ request: () => { throw new Error('WrongDocumentError') } })
    click({ isTrusted: true })
    expect(pointer.get()).toBe('Cooldown')
    expect(canvas.setAttribute).toHaveBeenCalledWith('data-pointer-lock', 'refused')
  })

  it('enters Cooldown and marks the canvas when the returned promise rejects', async () => {
    const { canvas, pointer, click } = setup({ request: () => Promise.reject(new Error('refused')) })
    click({ isTrusted: true })
    await Promise.resolve()
    await Promise.resolve()
    expect(pointer.get()).toBe('Cooldown')
    expect(canvas.setAttribute).toHaveBeenCalledWith('data-pointer-lock', 'refused')
  })

  it('does nothing while a modal is open or the canvas already holds the lock', () => {
    for (const overrides of [{ modalOpen: true }, { locked: true }]) {
      const { canvas, pointer, click } = setup(overrides)
      click({ isTrusted: true })
      expect(canvas.requestPointerLock).not.toHaveBeenCalled()
      expect(pointer.get()).toBe('Unlocked')
    }
  })

  it('unlocks audio only for a trusted click', () => {
    const trusted = setup()
    trusted.click({ isTrusted: true })
    expect(trusted.unlockAudio).toHaveBeenCalledOnce()
    const synthetic = setup()
    synthetic.click({ isTrusted: false })
    expect(synthetic.unlockAudio).not.toHaveBeenCalled()
  })
})

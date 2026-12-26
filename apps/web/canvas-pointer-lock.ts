import type { PointerStateController } from './pointer-state'

type CanvasPointerLockContext = {
  readonly canvas: Pick<HTMLCanvasElement, 'requestPointerLock' | 'setAttribute'>
  readonly document: { readonly pointerLockElement: unknown }
  readonly pointer: Pick<PointerStateController, 'send'>
  readonly uiModalOpen: () => boolean
  readonly unlockAudio: () => void
  readonly beginCaptureClick: () => void
}

/**
 * The canvas click that asks for the pointer lock, the only gesture the browser accepts for it.
 *
 * A refusal is not an error: some environments decline outright (Playwright on SwiftShader answers
 * `WrongDocumentError`). It enters Cooldown and leaves `data-pointer-lock="refused"` as the record.
 */
export const createCanvasPointerLockClick = (context: CanvasPointerLockContext) => (event: { readonly isTrusted: boolean }): void => {
  if (event.isTrusted) context.unlockAudio()
  if (context.uiModalOpen() || context.document.pointerLockElement === context.canvas) return
  const refused = (): void => {
    context.canvas.setAttribute('data-pointer-lock', 'refused')
    context.pointer.send({ _tag: 'LockError' })
  }
  // The browser holds `pointerlockchange` back until its next frame.
  const granted = (): void => {
    if (context.document.pointerLockElement === context.canvas) context.pointer.send({ _tag: 'LockChanged', locked: true })
  }
  context.beginCaptureClick()
  context.pointer.send({ _tag: 'RequestLock' })
  try {
    const requested: unknown = context.canvas.requestPointerLock()
    if (requested instanceof Promise) requested.then(granted, refused)
  } catch {
    refused()
  }
}

import type { Page } from '@playwright/test'

/**
 * Playwright's WebKit delivers real mouse moves but reports each as a move of 0 while the pointer is locked.
 * This supplies the distance between two such moves, in WebKit only. It sends no event and leaves events made
 * by a script as they are. A test that calls it does not check the movement that a real Safari reports.
 */
export const supplyWebKitMovement = async (page: Page, browserName: string): Promise<void> => {
  if (browserName !== 'webkit') return
  await page.addInitScript(() => {
    const travelled = new WeakMap<MouseEvent, { readonly movementX: number; readonly movementY: number }>()
    let last: { readonly x: number; readonly y: number } | undefined
    window.addEventListener('mousemove', (event) => {
      if (!event.isTrusted) return
      const { clientX: x, clientY: y } = event
      if (document.pointerLockElement !== null && last !== undefined) travelled.set(event, { movementX: x - last.x, movementY: y - last.y })
      last = { x, y }
    }, true)
    for (const axis of ['movementX', 'movementY'] as const) {
      const reported = Object.getOwnPropertyDescriptor(MouseEvent.prototype, axis)!
      Object.defineProperty(MouseEvent.prototype, axis, {
        ...reported,
        get(this: MouseEvent): number { return travelled.get(this)?.[axis] ?? Number(reported.get!.call(this)) },
      })
    }
  })
}

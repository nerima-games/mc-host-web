import type { Page } from '@playwright/test'

export const E2E_SESSION_ID = 'e2e'

// Headless Chromium dispatches synthetic mouse moves while pointer lock is held.
export const refusePointerLock = (page: Page): Promise<unknown> => page.addInitScript(() => {
  Element.prototype.requestPointerLock = () => {
    queueMicrotask(() => document.dispatchEvent(new Event('pointerlockerror')))
    return Promise.reject(new DOMException('refused by the test', 'WrongDocumentError'))
  }
})

export const startGameSession = (
  page: Page,
  sessionId: string = E2E_SESSION_ID,
): Promise<unknown> => page.goto(`/?${new URLSearchParams({
  session: sessionId,
  create: '1',
  name: sessionId,
  mode: 'survival',
}).toString()}`)

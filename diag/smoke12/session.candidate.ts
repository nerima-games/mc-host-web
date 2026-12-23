import type { Page } from '@playwright/test'

export const E2E_SESSION_ID = 'e2e'

const refusePointerLock = (page: Page): Promise<unknown> => page.addInitScript(() => {
  Element.prototype.requestPointerLock = () => {
    queueMicrotask(() => document.dispatchEvent(new Event('pointerlockerror')))
    return Promise.reject(new DOMException('refused by the test', 'WrongDocumentError'))
  }
})

export const startGameSession = (
  page: Page,
  sessionId: string = E2E_SESSION_ID,
): Promise<unknown> => refusePointerLock(page).then(() => page.goto(`/?${new URLSearchParams({
  session: sessionId,
  create: '1',
  name: sessionId,
  mode: 'survival',
}).toString()}`))

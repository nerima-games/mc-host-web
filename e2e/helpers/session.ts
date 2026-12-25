import type { BrowserContext, Page } from '@playwright/test'

export const E2E_SESSION_ID = 'e2e'

/**
 * Presses S04's start button (spec 10) as soon as a document loaded afterwards shows it.
 * The click is synthetic and grants no user activation, so the session starts without
 * pointer lock or resumed audio. A test of the button itself opens its page without this.
 */
export const autoStartSessions = async (target: Page | BrowserContext): Promise<void> => {
  await target.addInitScript(() => {
    new MutationObserver(() => {
      const start = document.querySelector<HTMLButtonElement>('[data-testid="btn-S04-start"]')
      if (start?.checkVisibility() === true) start.click()
    }).observe(document, { attributes: true, childList: true, subtree: true })
  })
}

// Headless Chromium dispatches synthetic mouse moves while pointer lock is held.
export const refusePointerLock = (page: Page): Promise<unknown> => page.addInitScript(() => {
  Element.prototype.requestPointerLock = () => {
    queueMicrotask(() => document.dispatchEvent(new Event('pointerlockerror')))
    return Promise.reject(new DOMException('refused by the test', 'WrongDocumentError'))
  }
})

export const startGameSession = async (
  page: Page,
  sessionId: string = E2E_SESSION_ID,
  difficulty?: 'peaceful',
): Promise<unknown> => {
  await autoStartSessions(page)
  return page.goto(`/?${new URLSearchParams({
    session: sessionId,
    create: '1',
    name: sessionId,
    mode: 'survival',
    ...(difficulty === undefined ? {} : { difficulty }),
  }).toString()}`)
}

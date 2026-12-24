import { expect, test, type Page } from '@playwright/test'
import { clearDatabase, DATABASE_NAME } from '../helpers/database'
import { startGameSession } from '../helpers/session'

const STORE_NAME = 'saves'
const SLOW_SAVE_MESSAGE = '保存中に問題が起きました。'

const quitFailure = (page: Page) =>
  page.locator('[data-screen="S13"][data-screen-state="failed"]').filter({ visible: true })

// IndexedDB runs readwrite transactions on one store in order. One that never
// runs out of requests keeps every later write waiting, without an error.
const blockSaves = (page: Page): Promise<void> => page.evaluate(({ databaseName, storeName }) => new Promise<void>((resolve, reject) => {
  const open = indexedDB.open(databaseName)
  open.onerror = () => reject(open.error)
  open.onsuccess = () => {
    let blocked = true
    Reflect.set(window, '__unblockSaves', () => { blocked = false })
    const transaction = open.result.transaction(storeName, 'readwrite')
    const store = transaction.objectStore(storeName)
    transaction.oncomplete = () => open.result.close()
    const keepOpen = (): void => {
      const request = store.get('')
      request.onsuccess = () => {
        resolve()
        if (blocked) keepOpen()
      }
      request.onerror = () => reject(request.error)
    }
    keepOpen()
  }
}), { databaseName: DATABASE_NAME, storeName: STORE_NAME })

const unblockSaves = (page: Page): Promise<void> => page.evaluate(() => {
  const unblock = Reflect.get(window, '__unblockSaves') as () => void
  unblock()
})

// Records in the page how long after the click on `testId` the failure is visible.
const timeFailureAfterClick = (page: Page, testId: string): Promise<void> => page.evaluate((id) => {
  document.addEventListener('click', (event) => {
    if (!(event.target instanceof Element) || event.target.closest(`[data-testid="${id}"]`) === null) return
    const clickedAt = performance.now()
    const observer = new MutationObserver(() => {
      const failure = [...document.querySelectorAll('[data-screen="S13"][data-screen-state="failed"]')].some((screen) => screen.checkVisibility())
      if (!failure) return
      observer.disconnect()
      Reflect.set(window, '__failureAfterMs', performance.now() - clickedAt)
    })
    observer.observe(document, { attributes: true, childList: true, subtree: true })
  }, { capture: true })
}, testId)

const failureAfterMs = (page: Page): Promise<unknown> => page.evaluate(() => Reflect.get(window, '__failureAfterMs') as unknown)

// Whether a close or reload would ask the player first.
const asksBeforeUnload = (page: Page): Promise<boolean> =>
  page.evaluate(() => !window.dispatchEvent(new Event('beforeunload', { cancelable: true })))

// Closes the tab as a player does, and stays when the browser asks.
const closeAndStay = async (page: Page): Promise<void> => {
  const asked = page.waitForEvent('dialog')
  await page.close({ runBeforeUnload: true })
  const dialog = await asked
  expect(dialog.type()).toBe('beforeunload')
  await dialog.dismiss()
}

test.beforeEach(async ({ page }) => {
  await clearDatabase(page)
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  // The loading screen stays up for a minimum time after boot and takes the keys.
  await expect(page.locator('#loading-root [data-mx-ui="loading"]')).toBeHidden()
})

// docs/ux 80 §4.4: a save the player waits for shows its failure after 10 s.
test('Save and Quit shows the failure 10 seconds after the click and leaves once the save finishes', async ({ page }) => {
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('save-quit-button')).toBeVisible()
  await timeFailureAfterClick(page, 'save-quit-button')
  await blockSaves(page)
  expect(await asksBeforeUnload(page)).toBe(false)

  await page.getByTestId('save-quit-button').click()
  expect(await asksBeforeUnload(page)).toBe(true)

  await expect(quitFailure(page)).toContainText(SLOW_SAVE_MESSAGE, { timeout: 15_000 })
  const elapsed = await failureAfterMs(page)
  expect(elapsed).toBeGreaterThanOrEqual(10_000)
  expect(elapsed).toBeLessThanOrEqual(11_000)
  for (const action of ['retry', 'export', 'quit']) {
    await expect(quitFailure(page).getByTestId(`btn-S13-${action}`)).toBeEnabled()
  }
  await expect(page).toHaveURL(/\?session=e2e/u)
  await closeAndStay(page)

  // The page leaves without a dialog: a listener still registered here would keep it.
  await unblockSaves(page)
  await expect(page).toHaveURL('/')
})

test('the crash screen shows the same failure when its save does not finish before the title', async ({ page }) => {
  await blockSaves(page)
  await timeFailureAfterClick(page, 'btn-S30-toTitle')
  await page.evaluate(() => { window.setTimeout(() => { throw new Error('thrown for the crash screen') }) })

  await page.getByTestId('btn-S30-toTitle').click()
  await closeAndStay(page)

  await expect(quitFailure(page)).toContainText(SLOW_SAVE_MESSAGE, { timeout: 15_000 })
  const elapsed = await failureAfterMs(page)
  expect(elapsed).toBeGreaterThanOrEqual(10_000)
  expect(elapsed).toBeLessThanOrEqual(11_000)
  await expect(page).toHaveURL(/\?session=e2e/u)

  await unblockSaves(page)
  await expect(page).toHaveURL('/')
})

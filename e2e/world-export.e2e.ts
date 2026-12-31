import { readFile } from 'node:fs/promises'

import { expect, test, type Page } from '@playwright/test'
import { strFromU8, unzipSync } from 'fflate'
import { lockPointer } from './drivers/input'
import { openFixture } from './helpers/open-fixture'

const refuseSaves = (page: Page): Promise<void> => page.evaluate(() => {
  const put = IDBObjectStore.prototype.put
  const add = IDBObjectStore.prototype.add
  Reflect.set(window, '__restoreSaveWrites', () => { IDBObjectStore.prototype.put = put; IDBObjectStore.prototype.add = add })
  const refuse = (): never => { throw new DOMException('quota exceeded', 'QuotaExceededError') }
  IDBObjectStore.prototype.put = refuse
  IDBObjectStore.prototype.add = refuse
})

const allowSaves = (page: Page): Promise<void> => page.evaluate(() => {
  const restore = Reflect.get(window, '__restoreSaveWrites') as () => void
  restore()
})

// Moving makes the world dirty; holding the key until the indicator reports a failure triggers the save.
const failSaveByMoving = async (page: Page): Promise<void> => {
  const indicator = page.locator('[data-mx-ui="save-indicator"]')
  await page.keyboard.down('KeyW')
  await expect(indicator).toHaveAttribute('data-screen-state', 'failed', { timeout: 20_000 })
  await page.keyboard.up('KeyW')
}

// docs/ux 20 S14 and docs/ux 10 S03: when the browser refuses saves, the save
// indicator still offers the world as one .zip file, written from memory. The
// notice describes that export only until the save state changes.
test('a failed save lets the player export the world as a zip, and the notice clears on the next save state change', async ({ page }, testInfo) => {
  page.on('console', (message) => {
    if (message.text().startsWith('[save-retry]')) console.info(message.text())
  })
  const fixture = await openFixture(page, 'F03')
  await lockPointer(page)
  await refuseSaves(page)

  const indicator = page.locator('[data-mx-ui="save-indicator"]')
  const notice = page.locator('[data-world-export]')
  await failSaveByMoving(page)

  // The game canvas takes every pointer event while the pointer is locked, so the
  // button is reachable only once the pause menu releases it (as ux-12 does).
  await page.keyboard.press('Escape')
  await expect(page.locator('#pause-root').getByRole('dialog')).toBeVisible()

  const exportButton = indicator.getByRole('button', { name: 'ファイルに書き出す' })
  await expect(exportButton).toBeVisible()
  const download = page.waitForEvent('download')
  await exportButton.click()
  const saved = await download

  expect(saved.suggestedFilename()).toMatch(/\.zip$/)
  const archive = unzipSync(new Uint8Array(await readFile(await saved.path())))
  expect(Object.keys(archive)).toEqual(['world.json'])
  expect(strFromU8(archive['world.json']!)).toContain(fixture.sessionId)
  await expect(notice).toHaveText(`書き出しました（${saved.suggestedFilename()}）`)

  // Saves recover: the export notice must go with the failure it belonged to.
  await allowSaves(page)
  await page.evaluate(() => {
    const events: Array<{ readonly at: number; readonly event: string }> = []
    Reflect.set(window, '__saveRetryEvents', events)
    const record = (event: string): void => {
      const entry = { at: performance.now(), event }
      events.push(entry)
      console.info('[save-retry]', JSON.stringify(entry))
    }
    const transaction = IDBDatabase.prototype.transaction
    Reflect.set(IDBDatabase.prototype, 'transaction', function (this: IDBDatabase, ...args: Parameters<IDBDatabase['transaction']>) {
      const result = Reflect.apply(transaction, this, args) as IDBTransaction
      record(`transaction ${result.mode} started`)
      result.addEventListener('complete', () => record('transaction complete'))
      result.addEventListener('abort', () => record(`transaction aborted: ${result.error?.name ?? 'unknown'}`))
      result.addEventListener('error', () => record(`transaction error: ${result.error?.name ?? 'unknown'}`))
      return result
    })
    document.addEventListener('click', (event) => {
      const target = event.target
      if (target instanceof Element && target.closest('button')?.textContent?.includes('もう一度保存') === true) record('retry clicked')
    }, true)
    const element = document.querySelector('[data-mx-ui="save-indicator"]')
    if (element !== null) new MutationObserver(() => record(`indicator ${element.getAttribute('data-screen-state') ?? 'missing'}`)).observe(element, { attributes: true, attributeFilter: ['data-screen-state'] })
  })
  try {
    await indicator.getByRole('button', { name: 'もう一度保存' }).click()
    await expect(indicator).toHaveAttribute('data-screen-state', 'recovered')
  } finally {
    const events: unknown = await page.evaluate(() => Reflect.get(window, '__saveRetryEvents'))
    await testInfo.attach('save-retry-events', { contentType: 'application/json', body: JSON.stringify(events) })
  }
  await expect(notice).toBeHidden()

  // A new failure starts without the old export notice.
  await refuseSaves(page)
  await page.getByTestId('resume-button').click()
  await expect(page.getByTestId('pause-overlay')).toBeHidden()
  await failSaveByMoving(page)
  await expect(notice).toBeHidden()

  expect(await page.evaluate(() => (window.__NERIMA_GAMES_QA__ as { stateChangingQaCommands: number } | undefined)?.stateChangingQaCommands)).toBe(0)
})

// docs/ux 30 S13: leaving through "export, then quit" must hand over the file before the page goes.
test('a save that fails before a reload offers the world as a zip and reloads only when told to quit', async ({ page }) => {
  const fixture = await openFixture(page, 'F03')
  await refuseSaves(page)
  await page.evaluate(() => { window.dispatchEvent(new Event('vite:preloadError', { cancelable: true })) })
  await page.getByTestId('btn-S30-saveAndReload').click()

  const download = page.waitForEvent('download')
  // The pause menu's quit screen keeps its own hidden copy of these buttons.
  await page.getByTestId('btn-S13-export').filter({ visible: true }).click()
  const saved = await download

  const reloaded = page.waitForEvent('load')
  await page.getByTestId('btn-S13-quit').filter({ visible: true }).click()
  await page.getByTestId('btn-S13-confirm').filter({ visible: true }).click()
  await reloaded

  const archive = unzipSync(new Uint8Array(await readFile(await saved.path())))
  expect(strFromU8(archive['world.json']!)).toContain(fixture.sessionId)
})

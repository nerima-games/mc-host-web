import { readFile } from 'node:fs/promises'

import { expect, test } from '@playwright/test'
import { strFromU8, unzipSync } from 'fflate'
import { lockPointer } from './drivers/input'
import { openFixture } from './helpers/open-fixture'

// docs/ux 20 S14 and docs/ux 10 S03: when the browser refuses saves, the save
// indicator still offers the world as one .zip file, written from memory.
test('a failed save lets the player export the world as a zip', async ({ page }) => {
  const fixture = await openFixture(page, 'F03')
  await lockPointer(page)
  await page.evaluate(() => {
    const refuse = (): never => { throw new DOMException('quota exceeded', 'QuotaExceededError') }
    IDBObjectStore.prototype.put = refuse
    IDBObjectStore.prototype.add = refuse
  })

  const indicator = page.locator('[data-mx-ui="save-indicator"]')
  await page.keyboard.down('KeyW')
  await expect(indicator).toHaveAttribute('data-screen-state', 'failed', { timeout: 20_000 })
  await page.keyboard.up('KeyW')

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

  await expect(page.locator('[data-world-export]')).toHaveText(`書き出しました（${saved.suggestedFilename()}）`)
  expect(await page.evaluate(() => (window.__NERIMA_GAMES_QA__ as { stateChangingQaCommands: number } | undefined)?.stateChangingQaCommands)).toBe(0)
})

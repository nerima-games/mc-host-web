import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { strFromU8, unzipSync } from 'fflate'

import { lockPointer } from './drivers/input'
import { openFixture } from './helpers/open-fixture'
import { callQa } from './helpers/qa'
import { startGameSession } from './helpers/session'

const FRAME_HOST = '/__e2e__/frame-host'

test('a browser without WebGL2 explains the failure and retries', async ({ page }) => {
  await page.addInitScript(() => {
    if (sessionStorage.getItem('e2e-webgl-blocked') !== null) return
    sessionStorage.setItem('e2e-webgl-blocked', 'true')
    const getContext = HTMLCanvasElement.prototype.getContext
    Reflect.set(HTMLCanvasElement.prototype, 'getContext', function (this: HTMLCanvasElement, ...args: Parameters<typeof getContext>) {
      return args[0] === 'webgl2' ? null : Reflect.apply(getContext, this, args)
    })
  })
  await page.goto('/')

  const failure = page.locator('[data-screen="S30"][data-screen-state="webgl"]')
  await expect(failure).toBeVisible()
  await expect(page.getByTestId('title-screen')).toBeHidden()

  await failure.getByTestId('btn-S30-retry').click()
  await expect(page.getByTestId('title-screen')).toBeVisible()
  await expect(failure).toBeHidden()
})

test('blocked browser storage is announced before play and can be accepted', async ({ page }) => {
  await page.addInitScript(() => {
    IDBFactory.prototype.open = () => { throw new DOMException('blocked by the test', 'SecurityError') }
  })
  await startGameSession(page, 'storage-blocked-e2e')

  const body = page.locator('body')
  const failure = page.locator('[data-screen="S30"][data-screen-state="storage"]')
  await expect(failure).toBeVisible()
  await expect(body).not.toHaveAttribute('data-mc-compose-boot', 'running')

  await failure.getByTestId('btn-S30-playWithoutSaving').click()
  await expect(failure).toBeHidden()
  await expect(body).toHaveAttribute('data-mc-compose-boot', 'running')
  await expect(page.getByTestId('text-S28-notSaving')).toHaveText('保存されません')
  await expect(page.getByTestId('text-S28-notSaving')).toBeVisible()
})

test('a session that saves shows no not-saving marker', async ({ page }) => {
  await startGameSession(page, 'storage-available-e2e')

  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await expect(page.getByTestId('text-S28-notSaving')).toBeHidden()
})

test('a framed page starts nothing and opens the game in its own tab', async ({ page, baseURL }) => {
  await page.route(`**${FRAME_HOST}`, (route) => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><title>Frame host</title><iframe src="/" width="1200" height="680"></iframe>',
  }))
  await page.goto(FRAME_HOST)

  const frame = page.frameLocator('iframe')
  const failure = frame.locator('[data-screen="S30"][data-screen-state="framed"]')
  await expect(failure).toBeVisible()
  await expect(frame.getByTestId('title-screen')).toBeHidden()

  const popup = page.waitForEvent('popup')
  await failure.getByTestId('btn-S30-openDirect').click()
  const direct = await popup
  await expect(direct).toHaveURL(new URL('/', baseURL).toString())
  await expect(direct.getByTestId('title-screen')).toBeVisible()
})

// docs/ux 30 S13: a world held in memory cannot be saved, so the page offers the file and keeps the world.
test('a new version while playing without saving offers the world as a file instead of reloading', async ({ page }) => {
  await page.addInitScript(() => {
    IDBFactory.prototype.open = () => { throw new DOMException('blocked by the test', 'SecurityError') }
  })
  await startGameSession(page, 'memory-update-e2e')
  await page.getByTestId('btn-S30-playWithoutSaving').click()
  const body = page.locator('body')
  await expect(body).toHaveAttribute('data-mc-compose-boot', 'running')

  await page.evaluate(() => { window.dispatchEvent(new Event('vite:preloadError', { cancelable: true })) })
  await expect(body).toHaveAttribute('data-session-paused', 'true')
  await page.getByTestId('btn-S30-saveAndReload').click()
  const failure = page.locator('[data-screen="S13"][data-screen-state="failed"]')
  await expect(failure).toContainText('保存されません')

  const download = page.waitForEvent('download')
  await page.getByTestId('btn-S13-export').filter({ visible: true }).click()
  expect((await download).suggestedFilename()).toMatch(/\.zip$/)
  await expect(failure).toBeVisible()

  await page.getByTestId('btn-S13-quit').filter({ visible: true }).click()
  await page.getByTestId('btn-S13-confirm').filter({ visible: true }).click()
  await expect(page.getByTestId('title-screen')).toBeVisible()
})

test('save and quit while playing without saving offers the world as a file', async ({ page }) => {
  await page.addInitScript(() => {
    IDBFactory.prototype.open = () => { throw new DOMException('blocked by the test', 'SecurityError') }
  })
  await startGameSession(page, 'memory-quit-e2e')
  await page.getByTestId('btn-S30-playWithoutSaving').click()
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

  await page.keyboard.press('Escape')
  await page.locator('[data-pause-action="save-and-quit"]').click()

  const failure = page.locator('[data-screen="S13"][data-screen-state="failed"]')
  await expect(failure).toContainText('保存されません')
  const download = page.waitForEvent('download')
  await page.getByTestId('btn-S13-export').filter({ visible: true }).click()
  expect((await download).suggestedFilename()).toMatch(/\.zip$/)
  await expect(failure).toBeVisible()
})

test('saving from death without browser storage keeps the world and blocks respawn', async ({ page }) => {
  await page.addInitScript(() => {
    IDBFactory.prototype.open = () => { throw new DOMException('blocked by the test', 'SecurityError') }
  })
  await startGameSession(page, 'memory-death-quit-e2e')
  await page.getByTestId('btn-S30-playWithoutSaving').click()
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running', { timeout: 30_000 })
  await callQa(page, 'gameplay.seedLethalFall')
  const death = page.locator('#hud-root [data-mx-ui="death"]')
  const respawn = death.getByRole('button', { name: 'リスポーン' })
  const saveQuit = death.getByRole('button', { name: '保存してタイトルへ' })
  await expect(saveQuit).toBeEnabled({ timeout: 60_000 })
  await saveQuit.focus()
  await page.keyboard.press('Shift+Tab')
  await expect(respawn).toBeFocused()
  await saveQuit.focus()
  await page.keyboard.press('Enter')

  const failure = page.locator('[data-screen="S13"][data-screen-state="failed"]').filter({ visible: true })
  await expect(failure).toContainText('保存されません')
  await expect(page.locator('body')).toHaveAttribute('data-session-paused', 'true')
  const focusableCount = await page.locator('button:visible:enabled, a[href]:visible, input:visible:enabled, select:visible:enabled, textarea:visible:enabled, [tabindex]:visible').count()
  for (let index = 0; index < focusableCount + 2; index += 1) {
    await page.keyboard.press('Shift+Tab')
    await expect(respawn).not.toBeFocused()
  }
  await expect(death).toBeVisible()
  await expect(failure).toBeVisible()
  expect(new URL(page.url()).searchParams.get('session')).toBe('memory-death-quit-e2e')
  const download = page.waitForEvent('download')
  await failure.getByTestId('btn-S13-export').focus()
  await page.keyboard.press('Enter')
  const saved = await download
  expect(saved.suggestedFilename()).toMatch(/\.zip$/)
  const archive = unzipSync(new Uint8Array(await readFile(await saved.path())))
  expect(strFromU8(archive['world.json']!)).toContain('memory-death-quit-e2e')
  await expect(failure).toBeVisible()
})

test('a save while playing without saving keeps the creation URL', async ({ page }) => {
  await page.addInitScript(() => {
    IDBFactory.prototype.open = () => { throw new DOMException('blocked by the test', 'SecurityError') }
  })
  await startGameSession(page, 'memory-url-e2e')
  await page.getByTestId('btn-S30-playWithoutSaving').click()
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  const creationUrl = '/?session=memory-url-e2e&create=1&name=memory-url-e2e&mode=survival&difficulty=normal'
  await expect(page).toHaveURL(creationUrl)

  await callQa(page, 'persistence.flush')
  await expect(page).toHaveURL(creationUrl)
})

test('a crash releases the pointer, stops the game, and leads through the save to the title', async ({ page }) => {
  await openFixture(page, 'F03')
  await lockPointer(page)

  await page.evaluate(() => { setTimeout(() => { throw new Error('thrown by the test') }) })

  const crash = page.locator('[data-screen="S30"][data-screen-state="crash"]')
  await expect(crash).toBeVisible()
  await expect.poll(() => page.evaluate(() => document.pointerLockElement === null)).toBe(true)
  await expect(page.locator('body')).toHaveAttribute('data-session-paused', 'true')

  await crash.getByTestId('btn-S30-toTitle').click()
  await expect(page.getByTestId('title-screen')).toBeVisible()
})

test('a lost graphics context pauses the game until the display is restored', async ({ page }) => {
  await openFixture(page, 'F03')
  await lockPointer(page)
  const lose = await page.evaluateHandle(() => {
    const extension = document.querySelector<HTMLCanvasElement>('#game-canvas')?.getContext('webgl2')?.getExtension('WEBGL_lose_context')
    if (extension === null || extension === undefined) throw new Error('WEBGL_lose_context is unavailable')
    extension.loseContext()
    return extension
  })

  await expect(page.locator('body')).toHaveAttribute('data-session-paused', 'true')
  await expect(page.locator('[data-pause-error]')).toHaveText('画面を復元しています')

  await lose.evaluate((extension) => extension.restoreContext())
  await expect(page.locator('[data-pause-error]')).toHaveText('')
  await page.getByTestId('resume-button').click()
  await expect(page.getByTestId('pause-overlay')).toBeHidden()
  await expect(page.locator('[data-screen="S30"]')).toBeHidden()
})

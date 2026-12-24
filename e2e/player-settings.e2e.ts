import { expect } from '@playwright/test'
import { catalogTags, test } from './catalog/cases/measured'

import { PLAYER_SETTINGS_KEY } from '../apps/web/settings'
import { callQa } from './helpers/qa'
import { autoStartSessions, startGameSession } from './helpers/session'

const CATALOG_TAGS = catalogTags('player-settings')

const installSettingsWriteFault = async (page: import('@playwright/test').Page): Promise<void> => {
  await page.addInitScript(({ settingsKey }) => {
    const faultState = { remaining: 0 }
    const consumed: Array<{ key: string; mode: IDBTransactionMode; operation: string }> = []
    const originalGet = IDBObjectStore.prototype.get
    const getWithFault = function (
      this: IDBObjectStore,
      query: IDBValidKey | IDBKeyRange,
    ): IDBRequest {
      if (this.transaction.mode === 'readwrite' && typeof query === 'string'
        && query === settingsKey && faultState.remaining > 0) {
        faultState.remaining -= 1
        consumed.push({ key: query, mode: this.transaction.mode, operation: 'get' })
        throw new DOMException('Injected settings write failure', 'InvalidStateError')
      }
      return originalGet.call(this, query)
    }
    IDBObjectStore.prototype.get = getWithFault
    ;(globalThis as unknown as { failNextSettingsWrite: () => void }).failNextSettingsWrite = () => {
      faultState.remaining += 1
    }
    ;(globalThis as unknown as { settingsWriteFaultReport: () => unknown }).settingsWriteFaultReport = () => ({
      remaining: faultState.remaining,
      consumed: [...consumed],
    })
  }, { settingsKey: PLAYER_SETTINGS_KEY })
}

const failNextSettingsWrite = (page: import('@playwright/test').Page): Promise<void> =>
  page.evaluate(() => {
    ;(globalThis as unknown as { failNextSettingsWrite: () => void }).failNextSettingsWrite()
  })

const expectSettingsWriteFaultConsumed = async (
  page: import('@playwright/test').Page,
  count: number,
): Promise<void> => {
  await expect.poll(() => page.evaluate(() =>
    (globalThis as unknown as { settingsWriteFaultReport: () => unknown }).settingsWriteFaultReport(),
  )).toEqual({
    remaining: 0,
    consumed: Array.from({ length: count }, () => ({
      key: PLAYER_SETTINGS_KEY,
      mode: 'readwrite',
      operation: 'get',
    })),
  })
}

test('player settings persist and preserve Escape priority from title and pause', { tag: CATALOG_TAGS.concat('@ledger:ux/pause-settings-savequit') }, async ({ page }) => {
  await page.goto('/')
  const settingsRoot = page.getByTestId('settings-root')
  const titleSettings = page.locator('[data-menu-entry="settings"]')

  await titleSettings.click()
  await expect(settingsRoot).toBeVisible()
  await expect(page.locator('[data-settings-close]')).toBeFocused()

  const renderDistance = page.locator('[data-render-distance]')
  const sensitivity = page.locator('[data-sensitivity]')
  await sensitivity.fill('175')
  await page.locator('[data-audio-enabled]').uncheck()
  await page.locator('[data-master]').fill('42')
  await page.locator('[data-sfx]').fill('23')
  await page.locator('[data-captions-enabled]').uncheck()

  const forwardBinding = page.locator('[data-binding-action="moveForward"]')
  const backwardBinding = page.locator('[data-binding-action="moveBackward"]')
  await forwardBinding.click()
  await page.keyboard.press('KeyS')
  await expect(forwardBinding).toHaveText('KeyS')
  await expect(forwardBinding).toBeFocused()
  await expect(backwardBinding).toHaveText('KeyW')
  await expect(page.locator('body')).toHaveAttribute('data-player-settings-persistence', 'saved')

  await forwardBinding.click()
  await page.keyboard.press('Escape')
  await expect(settingsRoot).toBeVisible()
  await expect(page.locator('[data-settings-status]')).toHaveText('Key capture cancelled.')
  await expect(forwardBinding).toBeFocused()

  await page.locator('[data-reset-bindings]').click()
  await expect(forwardBinding).toHaveText('KeyW')
  await expect(backwardBinding).toHaveText('KeyS')
  await expect(page.locator('[data-settings-status]')).toHaveText('Key bindings reset.')
  await forwardBinding.click()
  await page.keyboard.press('KeyS')
  await expect(forwardBinding).toHaveText('KeyS')
  await expect(backwardBinding).toHaveText('KeyW')
  await expect(page.locator('body')).toHaveAttribute('data-player-settings-persistence', 'saved')

  await page.keyboard.press('Escape')
  await expect(settingsRoot).toBeHidden()
  await expect(titleSettings).toBeFocused()

  await startGameSession(page, 'player-settings')
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await page.keyboard.press('Escape')
  await page.getByTestId('options-button').click()
  await expect(settingsRoot).toBeVisible()
  await expect(page.locator('[data-settings-close]')).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(renderDistance).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(sensitivity).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(renderDistance).toBeFocused()
  await page.keyboard.press('Shift+Tab')
  await expect(page.locator('[data-settings-close]')).toBeFocused()
  await expect(sensitivity).toHaveValue('175')
  await expect(page.locator('[data-audio-enabled]')).not.toBeChecked()
  await expect(page.locator('[data-master]')).toHaveValue('42')
  await expect(page.locator('[data-sfx]')).toHaveValue('23')
  await expect(page.locator('[data-captions-enabled]')).not.toBeChecked()
  await expect(forwardBinding).toHaveText('KeyS')

  await page.keyboard.press('Escape')
  await expect(settingsRoot).toBeHidden()
  await expect(page.getByTestId('options-button')).toBeFocused()
  await expect(page.getByTestId('pause-overlay')).toBeVisible()
  await expect(page.locator('body')).toHaveAttribute('data-session-paused', 'true')
})

test('settings dialog stays within a narrow mobile viewport', { tag: CATALOG_TAGS }, async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.goto('/')
  await page.locator('[data-menu-entry="settings"]').click()

  const layout = await page.getByTestId('settings-root').evaluate((root) => {
    const dialog = root.querySelector<HTMLElement>('.settings-dialog')
    if (dialog === null) throw new Error('settings dialog missing')
    const bounds = dialog.getBoundingClientRect()
    return {
      dialogLeft: bounds.left,
      dialogRight: bounds.right,
      rootClientWidth: root.clientWidth,
      rootScrollWidth: root.scrollWidth,
    }
  })

  expect(layout.dialogLeft).toBeGreaterThanOrEqual(0)
  expect(layout.dialogRight).toBeLessThanOrEqual(layout.rootClientWidth)
  expect(layout.rootScrollWidth).toBe(layout.rootClientWidth)
})

test('rapid setting changes finish saving before title navigation', { tag: CATALOG_TAGS }, async ({ page }) => {
  await autoStartSessions(page)
  await page.goto('/')
  await page.locator('[data-menu-entry="settings"]').click()

  await page.getByTestId('settings-root').evaluate((root) => {
    const sensitivity = root.querySelector<HTMLInputElement>('[data-sensitivity]')
    const close = root.querySelector<HTMLButtonElement>('[data-settings-close]')
    if (sensitivity === null || close === null) throw new Error('settings controls missing')

    for (let value = 50; value <= 245; value += 5) {
      sensitivity.value = String(value)
      sensitivity.dispatchEvent(new Event('input', { bubbles: true }))
    }
    close.click()

    const singlePlayer = document.querySelector<HTMLButtonElement>('[data-menu-entry="single-player"]')
    if (singlePlayer === null) throw new Error('single player control missing')
    singlePlayer.click()
    const newWorld = document.querySelector<HTMLButtonElement>('[data-menu-action="new-world"]')
    if (newWorld === null) throw new Error('new world control missing')
    newWorld.click()

    const name = document.querySelector<HTMLInputElement>('[data-mx-ui="menu-world-name"]')
    const confirm = document.querySelector<HTMLButtonElement>('[data-menu-action="confirm"]')
    if (name === null || confirm === null) throw new Error('new world form missing')
    name.value = 'Rapid Settings'
    name.dispatchEvent(new Event('input', { bubbles: true }))
    confirm.click()
  })

  // The title screen also reports `running`, so wait for the navigation first.
  await page.waitForURL(/\?session=rapid-settings-/u)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  // The URL stops being a creation URL once the first save exists.
  await callQa(page, 'persistence.flush')
  await expect(page).toHaveURL(/\?session=rapid-settings-[^&]+$/u)
  await page.keyboard.press('Escape')
  await page.getByTestId('options-button').click()
  await expect(page.locator('[data-sensitivity]')).toHaveValue('245')
})

test('settings write failures block navigation until a later save succeeds', { tag: CATALOG_TAGS }, async ({ page }) => {
  await installSettingsWriteFault(page)
  await startGameSession(page, 'settings-write-failure')
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await callQa(page, 'persistence.flush')
  await expect(page).toHaveURL(/\?session=settings-write-failure$/u)

  await page.keyboard.press('Escape')
  await expect(page.locator('body')).toHaveAttribute('data-session-paused', 'true')
  await expect(page.getByTestId('pause-overlay')).toBeVisible()
  await expect(page.getByTestId('settings-root')).toBeHidden()
  await page.getByTestId('options-button').click()
  await expect(page.getByTestId('settings-root')).toBeVisible()
  await expect(page.locator('[data-settings-close]')).toBeFocused()
  await expect(page.locator('[data-audio-enabled]')).toBeChecked()
  await failNextSettingsWrite(page)
  await page.locator('[data-audio-enabled]').click()
  await expectSettingsWriteFaultConsumed(page, 1)
  await expect(page.locator('[data-audio-enabled]')).toBeChecked()
  await expect(page.locator('[data-settings-error]')).toHaveText('Settings could not be saved.')
  await expect(page.locator('[data-settings-error]')).toHaveAttribute('role', 'alert')
  await page.locator('[data-settings-close]').click()
  await expect(page.getByTestId('settings-root')).toBeHidden()

  await page.getByTestId('save-quit-button').click()
  await expect(page).toHaveURL(/\?session=settings-write-failure$/u)
  // The crash screen keeps its own hidden copy of the quit screen.
  const failure = page.locator('[data-screen="S13"][data-screen-state="failed"]').filter({ visible: true })
  await expect(failure.getByRole('alert')).toContainText('Save failed. Your world is still open; please try again.')
  await expect(page.locator('body')).toHaveAttribute('data-session-paused', 'true')
  await failure.getByTestId('btn-S13-retry').click()
  await expect(page).toHaveURL('/')

  await page.locator('[data-menu-entry="settings"]').click()
  await expect(page.locator('[data-audio-enabled]')).toBeChecked()
  await page.locator('[data-audio-enabled]').uncheck()
  await expect(page.locator('body')).toHaveAttribute('data-player-settings-persistence', 'saved')
  await page.locator('[data-audio-enabled]').check()
  await expect(page.locator('body')).toHaveAttribute('data-player-settings-persistence', 'saved')
  await expect(page.locator('[data-audio-enabled]')).toBeChecked()
  await failNextSettingsWrite(page)
  await page.locator('[data-audio-enabled]').click()
  await expectSettingsWriteFaultConsumed(page, 1)
  await expect(page.locator('[data-audio-enabled]')).toBeChecked()
  await expect(page.locator('[data-settings-error]')).toHaveText('Settings could not be saved.')
  await page.locator('[data-settings-close]').click()
  await page.locator('[data-menu-entry="single-player"]').click()
  await page.locator('[data-mx-ui="menu-world-row"][data-session-id="settings-write-failure"]').click()
  await expect(page).toHaveURL('/')
  await expect(page.locator('#title-status')).toHaveText(
    'Could not finish saving settings. Please try again.',
  )

  await page.locator('[data-menu-panel="load-world"] [data-menu-action="back"]').click()
  await page.locator('[data-menu-entry="settings"]').click()
  await expect(page.locator('[data-audio-enabled]')).toBeChecked()
  await page.locator('[data-audio-enabled]').uncheck()
  await expect(page.locator('body')).toHaveAttribute('data-player-settings-persistence', 'saved')
  await page.locator('[data-settings-close]').click()
  await page.locator('[data-menu-entry="single-player"]').click()
  await page.locator('[data-mx-ui="menu-world-row"][data-session-id="settings-write-failure"]').click()
  await expect(page).toHaveURL('/?session=settings-write-failure')
})

test('corrupt saved settings warn until a valid change replaces the record', { tag: CATALOG_TAGS }, async ({ page }) => {
  await page.goto('/')
  const settings = page.locator('[data-menu-entry="settings"]')
  const error = page.locator('[data-settings-error]')
  const sensitivity = page.locator('[data-sensitivity]')
  await settings.click()
  await sensitivity.fill('175')
  await expect(page.locator('body')).toHaveAttribute('data-player-settings-persistence', 'saved')

  await page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('tsumiki-lands')
      request.addEventListener('success', () => resolve(request.result), { once: true })
      request.addEventListener('error', () => reject(request.error), { once: true })
    })
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction('saves', 'readwrite')
        const store = transaction.objectStore('saves')
        const request: IDBRequest<unknown> = store.get('mc-compose/player-settings')
        request.addEventListener('success', () => {
          const record = request.result
          if (typeof record !== 'object' || record === null) {
            transaction.abort()
            reject(new Error('saved settings record missing before corruption'))
            return
          }
          store.put({ ...record, envelope: null })
        }, { once: true })
        transaction.addEventListener('complete', () => resolve(), { once: true })
        transaction.addEventListener('error', () => reject(transaction.error), { once: true })
        transaction.addEventListener('abort', () => reject(transaction.error), { once: true })
      })
    } finally {
      database.close()
    }
  })

  await page.reload()
  await settings.click()
  await expect(error).toBeVisible()
  await expect(error).toHaveAttribute('role', 'alert')
  await expect(error).toHaveText('Saved settings could not be read. Changing a setting will replace them.')
  await page.locator('[data-settings-close]').click()
  await settings.click()
  await expect(error).toHaveText('Saved settings could not be read. Changing a setting will replace them.')

  await sensitivity.fill('180')
  await expect(page.locator('body')).toHaveAttribute('data-player-settings-persistence', 'saved')
  await expect(error).toBeEmpty()
  await page.reload()
  await settings.click()
  await expect(sensitivity).toHaveValue('180')
  await expect(error).toBeEmpty()
})

type DifficultySnapshot = {
  readonly difficulty: string
  readonly entities: ReadonlyArray<{ readonly id: string; readonly kind: string }>
  readonly environmentalContact: { readonly simulationElapsedSecs: number }
}

// The button starts at Normal and cycles through Hard to Peaceful.
for (const { difficulty, label, presses, spawnsZombie } of [
  { difficulty: 'normal', label: 'ノーマル', presses: 0, spawnsZombie: true },
  { difficulty: 'peaceful', label: 'ピースフル', presses: 2, spawnsZombie: false },
]) {
  test(`keeps ${difficulty} difficulty across a reload and applies it to hostile spawns`, { tag: CATALOG_TAGS.concat('@ledger:ux/difficulty-selector') }, async ({ page }) => {
    await autoStartSessions(page)
    await page.goto('/')
    await page.locator('[data-menu-entry="single-player"]').click()
    await page.locator('[data-menu-action="new-world"]').click()
    await page.locator('[data-mx-ui="menu-world-name"]').fill(`Difficulty ${difficulty}`)
    const selector = page.locator('[data-mx-ui="menu-difficulty"]')
    for (let press = 0; press < presses; press += 1) await selector.click()
    await expect(selector).toHaveAttribute('aria-label', `難易度: ${label}`)
    await page.locator('[data-menu-action="confirm"]').click()

    // The title screen also reports `running`, so wait for the navigation first.
    await page.waitForURL(new RegExp(`\\?session=difficulty-${difficulty}-`, 'u'))
    const sessionId = new URL(page.url()).searchParams.get('session')
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
    await page.keyboard.press('Escape')
    await page.getByTestId('save-quit-button').click()
    await expect(page).toHaveURL('/')

    await page.goto(`/?session=${sessionId}`)
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
    const before = await callQa<DifficultySnapshot>(page, 'gameplay.snapshot')
    expect(before.difficulty).toBe(difficulty)

    // The QA operation requests a zombie through the gameplay spawn rules.
    const knownIds = new Set(before.entities.map(({ id }) => id))
    await callQa(page, 'gameplay.seedZombiePursuitEncounter')
    const addedZombie = async (): Promise<boolean> =>
      (await callQa<DifficultySnapshot>(page, 'gameplay.snapshot')).entities
        .some(({ id, kind }) => kind === 'zombie' && !knownIds.has(id))
    if (spawnsZombie) {
      await expect.poll(addedZombie).toBe(true)
      return
    }
    // A second of simulation runs the spawn stage long after the request.
    await expect.poll(async () => (await callQa<DifficultySnapshot>(page, 'gameplay.snapshot'))
      .environmentalContact.simulationElapsedSecs).toBeGreaterThan(before.environmentalContact.simulationElapsedSecs + 1)
    expect(await addedZombie()).toBe(false)
  })
}

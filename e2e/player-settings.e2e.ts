import { expect } from '@playwright/test'
import { catalogTags, test } from './catalog/cases/measured'

import { PLAYER_SETTINGS_KEY } from '../apps/web/settings'
import { E2E_DEBUG_BASE_URL } from '../playwright.config'
import { changeGraphics, chooseGraphics } from './helpers/graphics'
import { callQa, callQaWithFrames } from './helpers/qa'
import { autoStartSessions, startGameSession } from './helpers/session'
import { waitForSimulationProgress } from './helpers/simulation-wait'
import { diskPixels, focalLengthOf, litPixels, lookWithMorningSunAt, MORNING, setTime, standAboveClouds, SUN_RADIUS } from './helpers/sky'
import { createWorldFromTitle, openWorldList, playWorld, titleSettingsButton, worldRow } from './helpers/title'
import { startWorld } from './helpers/world'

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
  const titleSettings = titleSettingsButton(page)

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
  await titleSettingsButton(page).click()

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
  await titleSettingsButton(page).click()

  await page.getByTestId('settings-root').evaluate((root) => {
    const sensitivity = root.querySelector<HTMLInputElement>('[data-sensitivity]')
    const close = root.querySelector<HTMLButtonElement>('[data-settings-close]')
    if (sensitivity === null || close === null) throw new Error('settings controls missing')

    for (let value = 50; value <= 245; value += 5) {
      sensitivity.value = String(value)
      sensitivity.dispatchEvent(new Event('input', { bubbles: true }))
    }
    close.click()

    const newWorld = document.querySelector<HTMLButtonElement>('[data-testid="btn-S01-primary"]')
    if (newWorld === null) throw new Error('new world control missing')
    newWorld.click()

    const name = document.querySelector<HTMLInputElement>('[data-testid="input-S02-name"]')
    const confirm = document.querySelector<HTMLButtonElement>('[data-testid="btn-S02-create"]')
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

  await titleSettingsButton(page).click()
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
  await openWorldList(page)
  await playWorld(worldRow(page, 'settings-write-failure'))
  await expect(page).toHaveURL('/')
  await expect(page.locator('#title-status')).toHaveText(
    'Could not finish saving settings. Please try again.',
  )

  await page.locator('[data-screen="S03"]').getByRole('button', { name: '戻る', exact: true }).click()
  await titleSettingsButton(page).click()
  await expect(page.locator('[data-audio-enabled]')).toBeChecked()
  await page.locator('[data-audio-enabled]').uncheck()
  await expect(page.locator('body')).toHaveAttribute('data-player-settings-persistence', 'saved')
  await page.locator('[data-settings-close]').click()
  await openWorldList(page)
  await playWorld(worldRow(page, 'settings-write-failure'))
  await expect(page).toHaveURL('/?session=settings-write-failure')
})

test('corrupt saved settings warn until a valid change replaces the record', { tag: CATALOG_TAGS }, async ({ page }) => {
  await page.goto('/')
  const settings = titleSettingsButton(page)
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

for (const { difficulty, spawnsZombie } of [
  { difficulty: 'normal', spawnsZombie: true },
  { difficulty: 'peaceful', spawnsZombie: false },
] as const) {
  test(`keeps ${difficulty} difficulty across a reload and applies it to hostile spawns`, { tag: CATALOG_TAGS.concat('@ledger:ux/difficulty-selector') }, async ({ page }) => {
    await autoStartSessions(page)
    await page.goto('/')
    await createWorldFromTitle(page, { name: `Difficulty ${difficulty}`, difficulty })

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

test('one key can be captured, traded on a conflict, and reset alone', { tag: CATALOG_TAGS.concat('@ledger:ux/key-remapping') }, async ({ page }) => {
  await page.goto('/')
  await titleSettingsButton(page).click()
  const key = (action: string) => page.locator(`[data-binding-action="${action}"]`)
  const reset = (action: string) => page.locator(`[data-reset-binding="${action}"]`)
  const status = page.locator('[data-settings-status]')
  const capture = async (action: string, code: string): Promise<void> => {
    await key(action).click()
    await expect(key(action)).toHaveText('Press a key...')
    await page.keyboard.press(code)
  }

  await test.step('capture', async () => {
    await expect(reset('moveForward')).toBeHidden()
    await capture('moveForward', 'KeyI')
    await expect(key('moveForward')).toHaveText('KeyI')
    await expect(status).toHaveText('Move forward set to KeyI.')
    await capture('jump', 'KeyJ')
    await expect(key('jump')).toHaveText('KeyJ')
  })
  await test.step('a key already in use is traded, so no key drives two actions', async () => {
    await capture('sneak', 'KeyD')
    await expect(status).toHaveText('Sneak and Move right swapped.')
    await expect(key('sneak')).toHaveText('KeyD')
    await expect(key('moveRight')).toHaveText('ShiftLeft')
  })
  await test.step('resetting one key leaves the other changes', async () => {
    await reset('sneak').click()
    await expect(key('sneak')).toHaveText('ShiftLeft')
    await expect(key('sneak')).toBeFocused()
    await expect(key('moveRight')).toHaveText('KeyD')
    await expect(reset('sneak')).toBeHidden()
    await expect(reset('moveRight')).toBeHidden()
    await expect(key('moveForward')).toHaveText('KeyI')
    await capture('jump', 'Delete')
    await expect(key('jump')).toHaveText('Space')
    await expect(key('moveForward')).toHaveText('KeyI')
  })
  await expect(page.locator('body')).toHaveAttribute('data-player-settings-persistence', 'saved')

  await test.step('the stored key moves the player after a page load, and the old one does not', async () => {
    await startGameSession(page, 'key-remapping', 'peaceful')
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
    await callQa(page, 'gameplay.seedSmokeGroundingEncounter')
    type Snapshot = { readonly environmentalContact: { readonly simulationElapsedSecs: number }; readonly fall: { readonly grounded: boolean }; readonly pose: { readonly feetPosition: { readonly x: number; readonly z: number } } }
    const read = () => callQaWithFrames<Snapshot>(page, 'gameplay.snapshot')
    const start = await waitForSimulationProgress(page, read, ({ fall }) => fall.grounded, { description: 'the player stands on the platform' })
    const movedBy = ({ pose }: Snapshot): number =>
      Math.hypot(pose.feetPosition.x - start.pose.feetPosition.x, pose.feetPosition.z - start.pose.feetPosition.z)
    await page.locator('#game-canvas').focus()
    await page.keyboard.down('KeyW')
    const held = await waitForSimulationProgress(
      page, read, ({ environmentalContact }) => environmentalContact.simulationElapsedSecs >= start.environmentalContact.simulationElapsedSecs + 1, { description: 'a second with the old key held' },
    )
    await page.keyboard.up('KeyW')
    expect(movedBy(held)).toBeLessThan(0.01)
    await page.keyboard.down('KeyI')
    await waitForSimulationProgress(page, read, (current) => movedBy(current) > 1, { description: 'the new key walks the player' })
    await page.keyboard.up('KeyI')
  })
})

test('the camera sways while the player walks, until the setting or reduced motion stops it', { tag: CATALOG_TAGS }, async ({ page }) => {
  await startGameSession(page, 'view-bobbing', 'peaceful')
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await callQa(page, 'gameplay.seedSmokeGroundingEncounter')
  type Snapshot = { readonly fall: { readonly grounded: boolean }; readonly pose: { readonly feetPosition: { readonly x: number; readonly z: number } } }
  const read = () => callQaWithFrames<Snapshot>(page, 'gameplay.snapshot')
  const canvas = page.locator('#game-canvas')
  /** How strongly the camera sways once the player has walked a block. */
  const swayWhileWalking = async (key: 'KeyW' | 'KeyS'): Promise<number> => {
    const start = await waitForSimulationProgress(page, read, ({ fall }) => fall.grounded, { description: 'the player stands on the platform' })
    await canvas.focus()
    await page.keyboard.down(key)
    await waitForSimulationProgress(page, read, ({ pose }) =>
      Math.hypot(pose.feetPosition.x - start.pose.feetPosition.x, pose.feetPosition.z - start.pose.feetPosition.z) > 1, { description: `${key} walks the player a block` })
    const sway = Number(await canvas.getAttribute('data-view-bobbing'))
    await page.keyboard.up(key)
    return sway
  }

  expect(await swayWhileWalking('KeyW')).toBeGreaterThan(0.02)
  await expect(canvas, 'the camera rests on the eye after the player stops').toHaveAttribute('data-view-bobbing', '0.000')

  await page.emulateMedia({ reducedMotion: 'reduce' })
  expect(await swayWhileWalking('KeyS')).toBe(0)

  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.keyboard.press('Escape')
  await page.getByTestId('options-button').click()
  await page.getByLabel('View bobbing').uncheck()
  await expect(page.locator('body')).toHaveAttribute('data-player-settings-persistence', 'saved')
  await page.locator('[data-settings-close]').click()
  await page.getByTestId('resume-button').click()
  await expect(page.getByTestId('pause-overlay')).toBeHidden()
  expect(await swayWhileWalking('KeyW')).toBe(0)
})

test.describe('field of view', () => {
  test.use({ baseURL: E2E_DEBUG_BASE_URL })

  test('the camera follows the setting from 30 to 110 degrees and across a page load', { tag: CATALOG_TAGS.concat('@ledger:ux/fov-celebration') }, async ({ page }, testInfo) => {
    // Left of the hand and clear of the crosshair at every field of view below.
    const pixel = { x: 560, y: 280 }
    const expectSunAt = async (fovDegrees: number): Promise<void> => {
      await look(lookWithMorningSunAt(pixel, fovDegrees))
      // The disk is parallel to the screen, so it is drawn larger the farther it is from the centre.
      const offCentre = Math.hypot(pixel.x - 640, pixel.y - 360) / focalLengthOf(fovDegrees)
      const expected = diskPixels(SUN_RADIUS, fovDegrees) * (1 + offCentre ** 2)
      await expect.poll(async () => {
        await setTime(page, MORNING)
        const lit = await litPixels(page, 200, { x: pixel.x - 90, y: pixel.y - 90, width: 180, height: 180 })
        return Math.abs(lit - expected) < expected * 0.15
      }, { message: `the sun covers about ${String(Math.round(expected))} pixels at ${String(fovDegrees)} degrees` }).toBe(true)
      await testInfo.attach(`${String(fovDegrees)} degrees`, { body: await page.screenshot(), contentType: 'image/png' })
    }

    await chooseGraphics(page, { fovDegrees: 30 })
    await startWorld(page, `field-of-view-${crypto.randomUUID()}`)
    const look = await standAboveClouds(page)
    await expectSunAt(30)
    await changeGraphics(page, { fovDegrees: 110 })
    await expectSunAt(110)
    await changeGraphics(page, { fovDegrees: 75 })
    await expectSunAt(75)
  })
})

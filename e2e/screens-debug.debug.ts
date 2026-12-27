import { expect, test, type Page } from '@playwright/test'
import { startGameSession } from './helpers/session'
import { callQa } from './helpers/qa'

test('freeze stops frames until unfreeze', async ({ page }) => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await expect.poll(async () => Number(await page.locator('body').getAttribute('data-frames'))).toBeGreaterThan(0)
  const dispatch = (operation: string, input: unknown) => page.evaluate(async (args) => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as { dispatch: (namespace: string, operation: string, input: unknown) => Promise<unknown> }
    return qa.dispatch('screens.debug', args.operation, args.input)
  }, { operation, input })
  expect(await dispatch('freeze', null)).toMatchObject({ _tag: 'Success' })
  const snapshot = () => callQa<{ environmentalContact: { simulationElapsedSecs: number } }>(page, 'gameplay.snapshot')
  const frozenTime = (await snapshot()).environmentalContact.simulationElapsedSecs
  const frames = await page.locator('body').getAttribute('data-frames')
  await page.waitForTimeout(1200)
  expect(await page.locator('body').getAttribute('data-frames')).toBe(frames)
  expect((await snapshot()).environmentalContact.simulationElapsedSecs).toBe(frozenTime)
  expect(await dispatch('unfreeze', 'invalid')).toMatchObject({ _tag: 'Failure' })
  expect(await page.locator('body').getAttribute('data-frames')).toBe(frames)
  expect(await dispatch('unfreeze', null)).toMatchObject({ _tag: 'Success' })
  await expect.poll(async () => Number(await page.locator('body').getAttribute('data-frames'))).toBeGreaterThan(Number(frames))
  const resumedTime = (await snapshot()).environmentalContact.simulationElapsedSecs
  expect(resumedTime).toBeGreaterThanOrEqual(frozenTime)
  expect(resumedTime - frozenTime).toBeLessThan(1)
})

test('settings persistence display catches up after freeze', async ({ page }) => {
  await page.goto('/')
  const result = await page.evaluate(async () => {
    const modulePath = '/apps/web/settings-view.ts'
    const { createSettingsView } = await import(modulePath)
    const root = document.createElement('div')
    document.body.append(root)
    let frozen = false
    const view = createSettingsView(document, root, {
      onChange: () => {}, onClose: () => {}, shouldRender: () => !frozen,
    })
    const before = root.innerHTML
    frozen = true
    view.reportPersistenceError('Save failed')
    const during = root.innerHTML
    frozen = false
    view.refreshPersistence()
    const after = root.innerHTML
    view.dispose()
    root.remove()
    return { before, during, after, hasSaveIndicator: root.querySelector('[data-mx-ui="save-indicator"]') !== null }
  })
  expect(result.during).toBe(result.before)
  expect(result.after).not.toBe(result.before)
  expect(result.after).toContain('Save failed')
  expect(result.hasSaveIndicator).toBe(false)
})

for (const stage of ['generation-0.25', 'generation-0.5', 'render-preparation-0.75']) {
  test(`loading holds at ${stage} until released`, async ({ page }) => {
    await page.addInitScript((value) => { Reflect.set(globalThis, '__SCREENS_LOADING_HOLD__', value) }, stage)
    await startGameSession(page)
    const dispatch = (action: string) => page.evaluate(async (input) => {
      const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as { dispatch: (namespace: string, operation: string, input: string) => Promise<unknown> } | undefined
      return qa?.dispatch('screens.debug', 'holdLoading', input)
    }, action)
    await expect.poll(() => dispatch('status')).toEqual({ _tag: 'Success', value: stage })
    expect(await dispatch('invalid')).toMatchObject({ _tag: 'Failure' })
    expect(await dispatch('status')).toEqual({ _tag: 'Success', value: stage })
    const countBeforeRelease = await page.evaluate(() => (Reflect.get(window as object, '__NERIMA_GAMES_QA__') as { stateChangingQaCommands: number }).stateChangingQaCommands)
    expect(await dispatch('release')).toEqual({ _tag: 'Success', value: stage })
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
    const countAfterBoot = await page.evaluate(() => (Reflect.get(window as object, '__NERIMA_GAMES_QA__') as { stateChangingQaCommands: number }).stateChangingQaCommands)
    expect(countAfterBoot).toBeGreaterThanOrEqual(countBeforeRelease + 1)
  })
}

const screensDebug = (page: Page, operation: string, input: unknown) => page.evaluate(async (args) => {
  const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as { dispatch: (namespace: string, operation: string, input: unknown) => Promise<unknown> }
  return qa.dispatch('screens.debug', args.operation, args.input)
}, { operation, input })

test('saving from the death screen flushes the session before leaving', async ({ page }) => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await callQa(page, 'gameplay.seedLethalFall')
  const death = page.locator('#hud-root [data-mx-ui="death"]')
  const respawn = death.getByRole('button', { name: 'リスポーン' })
  const saveQuit = death.getByRole('button', { name: '保存してタイトルへ' })
  await expect(saveQuit).toBeEnabled({ timeout: 60_000 })
  await saveQuit.focus()
  await page.keyboard.press('Shift+Tab')
  await expect(respawn).toBeFocused()
  expect(await screensDebug(page, 'holdFlush', 'arm')).toMatchObject({ _tag: 'Success' })
  await saveQuit.focus()
  await page.keyboard.press('Enter')
  await expect.poll(() => screensDebug(page, 'holdFlush', 'status')).toEqual({ _tag: 'Success', value: { armed: true, holding: true } })
  await expect(page.locator('body')).toHaveAttribute('data-session-paused', 'true')
  const focusableCount = await page.locator('button:visible:enabled, a[href]:visible, input:visible:enabled, select:visible:enabled, textarea:visible:enabled, [tabindex]:visible').count()
  for (let index = 0; index < focusableCount + 2; index += 1) {
    await page.keyboard.press('Shift+Tab')
    await expect(respawn).not.toBeFocused()
  }
  await page.keyboard.press('Enter')
  await expect(death).toBeVisible()
  expect(new URL(page.url()).searchParams.get('session')).toBe('e2e')
  expect(await screensDebug(page, 'holdFlush', 'release')).toMatchObject({ _tag: 'Success' })
  await expect.poll(() => new URL(page.url()).searchParams.has('session')).toBe(false)
})

test('save and quit stays at the flush stage while held and leaves after release', async ({ page }) => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('pause-overlay')).toBeVisible()
  expect(await screensDebug(page, 'holdFlush', 'arm')).toEqual({ _tag: 'Success', value: { armed: true, holding: false } })
  await page.locator('[data-pause-action="save-and-quit"]').click()
  await expect.poll(() => screensDebug(page, 'holdFlush', 'status')).toEqual({ _tag: 'Success', value: { armed: true, holding: true } })
  await expect(page.locator('[data-pause-action="save-and-quit"]')).toHaveAttribute('aria-busy', 'true')
  expect(new URL(page.url()).searchParams.get('session')).toBe('e2e')
  expect(await screensDebug(page, 'holdFlush', 'release')).toEqual({ _tag: 'Success', value: { armed: false, holding: false } })
  await expect.poll(() => new URL(page.url()).searchParams.has('session')).toBe(false)
})

test('a held save shows its failure after 10 seconds and still leaves once released', async ({ page }) => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await page.keyboard.press('Escape')
  await expect(page.getByTestId('pause-overlay')).toBeVisible()
  expect(await screensDebug(page, 'holdFlush', 'arm')).toMatchObject({ _tag: 'Success' })
  await page.locator('[data-pause-action="save-and-quit"]').click()
  const quitScreen = (state: 'running' | 'failed') =>
    page.locator(`[data-screen="S13"][data-screen-state="${state}"]`).filter({ visible: true })
  await expect(quitScreen('running')).toBeVisible()
  await expect(quitScreen('failed')).toContainText('保存中に問題が起きました。', { timeout: 15_000 })
  expect(new URL(page.url()).searchParams.get('session')).toBe('e2e')
  expect(await screensDebug(page, 'holdFlush', 'release')).toMatchObject({ _tag: 'Success' })
  await expect.poll(() => new URL(page.url()).searchParams.has('session')).toBe(false)
})

test('setPointerState Cooldown shows the relock message and returns to Unlocked after one second', async ({ page }) => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  expect(await screensDebug(page, 'setPointerState', 'Sideways')).toMatchObject({ _tag: 'Failure' })
  expect(await screensDebug(page, 'setPointerState', 'Cooldown')).toMatchObject({ _tag: 'Success' })
  expect(await callQa<string>(page, 'pointer.state')).toBe('Cooldown')
  await expect(page.locator('[data-pause-error]')).toContainText('カーソルを固定できませんでした')
  await expect.poll(() => callQa<string>(page, 'pointer.state')).toBe('Unlocked')
})

test('the HUD shows the Japanese time cue and, once dead, the death coordinates', async ({ page }) => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await expect(page.locator('html')).toHaveAttribute('lang', 'ja')
  const hud = page.locator('[data-mx-ui="hud"]')
  const setTime = async (ticks: number) => expect(await screensDebug(page, 'setTime', ticks)).toMatchObject({ _tag: 'Success' })
  const lines = async () => (await hud.innerText()).split('\n')
  await setTime(12000)
  await expect.poll(lines).toContain('昼')
  expect((await lines()).some((line) => line.startsWith('日没まで '))).toBe(false)
  await setTime(17520)
  await expect.poll(lines).toContain('夕暮れ')
  expect((await lines()).some((line) => /^日没まで \d+:\d{2}$/.test(line))).toBe(true)
  await setTime(21600)
  await expect.poll(lines).toContain('夜')
  expect((await lines()).some((line) => line.startsWith('日没まで '))).toBe(false)
  expect(await screensDebug(page, 'setVitals', { health: 0, hunger: 20, oxygen: 10 })).toMatchObject({ _tag: 'Success' })
  await expect(hud).toContainText('死亡しました')
  await expect(hud).toContainText(/座標: .*\d/)
})

import { expect, test } from '@playwright/test'
import { startGameSession } from './helpers/session'

test('freeze stops frames until unfreeze', async ({ page }) => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await expect.poll(async () => Number(await page.locator('body').getAttribute('data-frames'))).toBeGreaterThan(0)
  const dispatch = (operation: string, input: unknown) => page.evaluate(async (args) => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as { dispatch: (namespace: string, operation: string, input: unknown) => Promise<unknown> }
    return qa.dispatch('screens.debug', args.operation, args.input)
  }, { operation, input })
  expect(await dispatch('freeze', null)).toMatchObject({ _tag: 'Success' })
  const frames = await page.locator('body').getAttribute('data-frames')
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))))
  expect(await page.locator('body').getAttribute('data-frames')).toBe(frames)
  expect(await dispatch('unfreeze', 'invalid')).toMatchObject({ _tag: 'Failure' })
  expect(await page.locator('body').getAttribute('data-frames')).toBe(frames)
  expect(await dispatch('unfreeze', null)).toMatchObject({ _tag: 'Success' })
  await expect.poll(async () => Number(await page.locator('body').getAttribute('data-frames'))).toBeGreaterThan(Number(frames))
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

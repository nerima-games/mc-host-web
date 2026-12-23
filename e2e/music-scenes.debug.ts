import { expect, test, type Page } from '@playwright/test'

import { autoStartSessions } from './helpers/session'

const track = (scene: string): string => `mc-audio:music/${scene}`

const dispatch = (page: Page, namespace: string, operation: string, input: unknown = null): Promise<unknown> =>
  page.evaluate(async (call) => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as {
      readonly dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ _tag: string; value?: unknown; error?: unknown }>
    }
    const result = await qa.dispatch(call.namespace, call.operation, call.input)
    if (result._tag !== 'Success') throw new Error(`${call.operation}: ${JSON.stringify(result.error)}`)
    return result.value
  }, { namespace, operation, input })

const expectSounding = async (page: Page, scene: string): Promise<void> => {
  await expect(page.locator('body')).toHaveAttribute('data-music-scene', scene, { timeout: 20_000 })
  await expect(page.locator('body')).toHaveAttribute('data-music-track', track(scene), { timeout: 20_000 })
  await expect(page.locator('[data-music-load-failure]')).toHaveCount(0)
}

const watchTrackRequests = (page: Page): Array<string> => {
  const requested: Array<string> = []
  page.on('request', (request) => {
    const name = /\/audio\/music\/([a-z]+)\.ogg/u.exec(request.url())?.[1]
    if (name !== undefined && request.resourceType() === 'fetch') requested.push(name)
  })
  return requested
}

const startSession = async (page: Page, session: string, mode: 'survival' | 'creative'): Promise<void> => {
  await autoStartSessions(page)
  await page.goto(`/?${new URLSearchParams({ session, create: '1', name: session, mode }).toString()}`)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await page.locator('canvas').click({ position: { x: 8, y: 8 } })
  // The default seed spawns the player under the sea, which outranks day and creative.
  await dispatch(page, 'gameplay', 'leaveSubmergedSwimmingEncounter')
}

test('a session switches tracks as the game state reaches each scene', async ({ page }) => {
  test.setTimeout(180_000)
  const requested = watchTrackRequests(page)
  await startSession(page, 'music-survival', 'survival')
  await expectSounding(page, 'day')
  expect(requested.filter((scene) => scene !== 'day' && scene !== 'underwater')).toEqual([])

  await dispatch(page, 'world.debug', 'setTime', 0)
  await expectSounding(page, 'night')
  await dispatch(page, 'world.debug', 'setTime', 12_000)
  await expectSounding(page, 'day')

  await dispatch(page, 'gameplay', 'enterNether')
  await expectSounding(page, 'nether')
  await dispatch(page, 'gameplay', 'enterEnd')
  await expectSounding(page, 'end')
  await dispatch(page, 'gameplay', 'enterOverworld')
  await expectSounding(page, 'day')

  await dispatch(page, 'gameplay', 'seedSubmergedSwimmingEncounter')
  await expectSounding(page, 'underwater')
  await dispatch(page, 'gameplay', 'leaveSubmergedSwimmingEncounter')
  await expectSounding(page, 'day')

  // A shaft under the player's feet with water at the bottom, below the cave line.
  const snapshot = await dispatch(page, 'gameplay', 'snapshot') as { pose: { feetPosition: { x: number; y: number; z: number } } }
  const { x, y, z } = snapshot.pose.feetPosition
  const column = { x: Math.floor(x), z: Math.floor(z) }
  await dispatch(page, 'world.debug', 'setBlock', { block: 'stone', ...column, y: 34 })
  await dispatch(page, 'world.debug', 'setBlock', { block: 'water', ...column, y: 35 })
  for (let level = 36; level <= Math.ceil(y); level += 1) {
    await dispatch(page, 'world.debug', 'setBlock', { block: 'air', ...column, y: level })
  }
  await expectSounding(page, 'cave')

  expect([...requested].sort()).toEqual(['cave', 'day', 'end', 'nether', 'night', 'underwater'])
})

test('a creative session plays the creative track', async ({ page }) => {
  await startSession(page, 'music-creative', 'creative')
  await expectSounding(page, 'creative')
})

test('a missing track is put on screen and leaves the scene silent', async ({ page }) => {
  await page.route(/\/audio\/music\/day\.ogg/u, (route) =>
    route.request().resourceType() === 'fetch' ? route.fulfill({ status: 404 }) : route.continue())
  await startSession(page, 'music-missing', 'survival')

  await expect(page.locator('[data-music-load-failure="day"]')).toHaveText('Music unavailable: day', { timeout: 20_000 })
  await expect(page.locator('body')).toHaveAttribute('data-music-track', '')
})

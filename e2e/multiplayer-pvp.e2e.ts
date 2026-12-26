import { expect, test } from '@playwright/test'
import { mobInFrontOfPlayer, playerBehindBlock, playerCombat, traceLook } from './catalog/exec/t1/s12-pvp'
import { floor, withServer, Y } from './catalog/exec/t1/s12-multiplayer-server'
import { lockPointer, lookAt, moveLook } from './drivers/input'
import { walkTo } from './drivers/navigate'
import { pose } from './drivers/observe'
import { startGameSession } from './helpers/session'

test.use({ channel: 'chromium' })

test('multiplayer PvP applies damage and supports respawn', async ({ browser }) => {
  await playerCombat(browser)
})

test('multiplayer PvP respects solid block cover', async ({ browser }) => {
  await playerBehindBlock(browser)
})

test('multiplayer melee sends one command to the nearest mob', async ({ browser }) => {
  await mobInFrontOfPlayer(browser)
})

test('observe the UX look input with one page', async ({ page }) => {
  await startGameSession(page, 'ux-04')
  await lockPointer(page)
  await traceLook(page, 'single-page')
  const before = await pose(page)
  await moveLook(page, 840, 360)
  await expect.poll(async () => Math.abs((await pose(page)).yawRadians - before.yawRadians)).toBeGreaterThan(0.01)
  const target = await pose(page)
  await lookAt(page, target.yawRadians + 0.2, target.pitchRadians)
  expect(Math.abs((await pose(page)).yawRadians - target.yawRadians - 0.2)).toBeLessThan(0.02)
})

test('observe the S-02 look input with two pages', async ({ browser }) => {
  await withServer(browser, {
    players: {
      alice: { at: { x: 4.5, y: Y, z: 10.5 }, item: { item: 'dirt', count: 5 } },
      bob: { at: { x: 11.5, y: Y, z: 10.5 } },
    },
    blocks: floor([0, 0], [15, 15]),
  }, async ({ alice }) => {
    await traceLook(alice!.page, 'two-page')
    expect(await walkTo(alice!.page, { x: 6.5, y: Y, z: 7.5 }, { timeoutMs: 240_000 })).toBe(true)
  })
})

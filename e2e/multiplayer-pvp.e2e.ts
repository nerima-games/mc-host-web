import { test } from '@playwright/test'
import { mobInFrontOfPlayer, playerBehindBlock, playerCombat } from './catalog/exec/t1/s12-pvp'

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


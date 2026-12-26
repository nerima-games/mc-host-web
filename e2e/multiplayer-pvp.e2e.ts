import { test } from '@playwright/test'
import { playerBehindBlock, playerCombat } from './catalog/exec/t1/s12-pvp'

test('multiplayer PvP applies damage and supports respawn', async ({ browser }) => {
  await playerCombat(browser)
})

test('multiplayer PvP respects solid block cover', async ({ browser }) => {
  await playerBehindBlock(browser)
})

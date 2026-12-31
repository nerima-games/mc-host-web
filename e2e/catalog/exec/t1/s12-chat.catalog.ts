import { expect } from '@playwright/test'

import { test } from '../../cases/measured'
import { floor, withServer, Y } from './s12-multiplayer-server'

test('S-03 a chat message reaches another player', { tag: ['@catalog:t1/S-03'] }, async ({ browser }) => {
  await withServer(browser, {
    players: {
      alice: { at: { x: 4.5, y: Y, z: 10.5 } },
      bob: { at: { x: 11.5, y: Y, z: 10.5 } },
    },
    blocks: floor([0, 0], [15, 15]),
  }, async ({ alice, bob }) => {
    await alice!.page.locator('#game-canvas').focus()
    await alice!.page.keyboard.press('KeyT')
    const input = alice!.page.getByTestId('input-S19-chat')
    await input.fill('Hello from Alice')
    await input.press('Enter')
    await expect(bob!.page.locator('#multiplayer-chat-log li').last()).toHaveText('<alice> Hello from Alice', { timeout: 30_000 })
  })
})

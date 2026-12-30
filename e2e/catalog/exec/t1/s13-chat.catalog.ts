import { expect } from '@playwright/test'

import { lockPointer } from '../../../drivers/input'
import { openFixture } from '../../../helpers/open-fixture'
import { test } from '../../cases/measured'
import { floor, withServer, Y } from './s12-multiplayer-server'

test('B-11 T opens chat in singleplayer', { tag: ['@catalog:t1/B-11'] }, async ({ page }) => {
  await openFixture(page, 'F01')
  await lockPointer(page)
  await page.keyboard.press('KeyT')
  await expect(page.getByTestId('input-S19-chat')).toBeVisible()
})

test('B-11 T opens chat in multiplayer', { tag: ['@catalog:t1/B-11'] }, async ({ browser }) => {
  await withServer(browser, {
    players: { alice: { at: { x: 8.5, y: Y, z: 8.5 } } },
    blocks: floor([0, 0], [15, 15]),
  }, async ({ alice }) => {
    await alice!.page.keyboard.press('KeyT')
    await expect(alice!.page.getByTestId('input-S19-chat')).toBeVisible()
  })
})

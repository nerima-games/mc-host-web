import { expect, test } from '@playwright/test'

import { floor, withServer, Y } from './catalog/exec/t1/s12-multiplayer-server'

test.use({ channel: 'chromium' })

for (const limit of ['frame', 'queue'] as const) {
  test(`shows the ${limit} limit reason while paused`, async ({ browser }) => {
    await withServer(browser, {
      players: { alice: { at: { x: 8.5, y: Y, z: 8.5 } } },
      blocks: floor([0, 0], [15, 15]),
    }, async ({ alice }) => {
      const page = alice!.page
      await page.keyboard.press('Escape')
      await expect(page.locator('body')).toHaveAttribute('data-session-paused', 'true')
      await page.evaluate((kind) => {
        const socket: unknown = Reflect.get(window, '__pausedLimitSocket')
        if (!(socket instanceof WebSocket)) throw new Error('multiplayer websocket was not opened')
        const count = kind === 'frame' ? 1 : 1025
        const data = kind === 'frame' ? 'x'.repeat(1_048_577) : 'x'
        for (let index = 0; index < count; index += 1) socket.dispatchEvent(new MessageEvent('message', { data }))
      }, limit)
      const status = page.locator('#multiplayer-status')
      await expect(status).toHaveText(`websocket ${limit === 'frame' ? 'frame' : 'inbound queue'} limit exceeded`)
      await expect(status).toBeVisible()
      await expect(page.locator('body')).toHaveAttribute('data-session-paused', 'true')
    }, {
      alice: async (page) => {
        await page.addInitScript(() => {
          window.WebSocket = new Proxy(window.WebSocket, {
            construct(target, args, newTarget) {
              const socket: WebSocket = Reflect.construct(target, args, newTarget)
              Reflect.set(window, '__pausedLimitSocket', socket)
              return socket
            },
          })
        })
      },
    })
  })
}

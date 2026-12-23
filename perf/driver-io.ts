import { CANVAS_CENTER_X } from './browser'
import type { DriverIo } from './driver'
import type { Page } from '@playwright/test'
import { readPlayer } from './observe'
import { setTimeout as sleep } from 'node:timers/promises'

const CANVAS_CENTER_Y = 360
const CLICK_LIMIT_MS = 10_000

/** The driver's hands: real mouse and keyboard, and nothing that changes state by command. */
export const makeDriverIo = (page: Page): DriverIo => {
  const mouse = { column: CANVAS_CENTER_X, row: CANVAS_CENTER_Y }
  const targets = { canvas: '#game-canvas', respawn: '[data-mx-ui="respawn"]', resume: '[data-pause-action="resume"]' } as const
  return {
    click: async (target) => { await page.locator(targets[target]).click({ timeout: CLICK_LIMIT_MS }) },
    observe: async () => {
      const player = await readPlayer(page)
      if (!player) { return null }
      const screen = await page.evaluate(() => ({
        inventoryOpen: document.body.getAttribute('data-inventory-open') === 'true',
        paused: document.querySelector('[data-pause-action="resume"]')?.checkVisibility() ?? false,
        pointerLocked: document.pointerLockElement?.id === 'game-canvas',
      }))
      return { dead: player.dead, pitch: player.pitch, 'x': player.x, yaw: player.yaw, 'z': player.z, ...screen }
    },
    setButton: async (button, down) => {
      if (down) {
        await page.mouse.down({ button })
      } else {
        await page.mouse.up({ button })
      }
    },
    setKey: async (code, down) => {
      if (down) {
        await page.keyboard.down(code)
      } else {
        await page.keyboard.up(code)
      }
    },
    turn: async (dx, dy) => {
      mouse.column += dx
      mouse.row += dy
      await page.mouse.move(mouse.column, mouse.row)
    },
    wait: async (ms) => { await sleep(ms) },
  }
}

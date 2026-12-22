import { expect, test, type Page } from '@playwright/test'

const track = (scene: string): string => `mc-audio:music/${scene}`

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

// Headless Chromium starts audio unprompted, so the context is held suspended
// until a gesture, as a player's browser holds it.
const holdAudioUntilGesture = async (page: Page): Promise<void> => {
  await page.addInitScript(() => {
    globalThis.AudioContext = class extends AudioContext {
      constructor() {
        super()
        void this.suspend()
      }
    }
  })
}

test('the title screen plays the title track after a user gesture, fetching only that one', async ({ page }) => {
  const requested = watchTrackRequests(page)
  await holdAudioUntilGesture(page)
  await page.goto('/')
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await expect(page.locator('body')).toHaveAttribute('data-music-track', '')
  expect(requested).toEqual([])

  await page.keyboard.press('Shift')

  await expectSounding(page, 'title')
  expect(requested).toEqual(['title'])
})


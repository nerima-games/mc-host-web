import type { Page } from '@playwright/test'
import { moveLook } from '../input'

export const seekWood = async (page: Page, explore: boolean): Promise<void> => {
  let bestScore = 0
  let best = 0
  for (let direction = 0; direction < 8; direction += 1) {
    const image = (await page.screenshot()).toString('base64')
    const score = await page.evaluate(async (base64) => {
      const picture = new Image()
      picture.src = `data:image/png;base64,${base64}`
      await picture.decode()
      const canvas = document.createElement('canvas')
      canvas.width = picture.width
      canvas.height = picture.height
      const context = canvas.getContext('2d')
      if (!context) throw new Error('Cannot inspect screenshot')
      context.drawImage(picture, 0, 0)
      const pixels = context.getImageData(canvas.width / 4, canvas.height / 4, canvas.width / 2, canvas.height / 2).data
      let count = 0
      for (let i = 0; i < pixels.length; i += 4) {
        const red = pixels[i] ?? 0
        const green = pixels[i + 1] ?? 0
        const blue = pixels[i + 2] ?? 0
        if (red > 55 && red > green * 1.12 && green > blue * 1.12 && blue < 130) count += 1
      }
      return count
    }, image)
    if (score > bestScore) { bestScore = score; best = direction }
    await moveLook(page, 640 + (direction + 1) * 357, 360)
  }
  if (bestScore === 0) throw new Error('画面から原木の色を見つけられない')
  await moveLook(page, 640 + (8 + best + (explore ? 1 : 0)) * 357, 360)
}

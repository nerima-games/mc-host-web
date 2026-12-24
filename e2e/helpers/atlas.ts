import { readFileSync } from 'node:fs'

import type { Page } from '@playwright/test'

export type BundledAtlas = 'block-textures' | 'item-icons'

export const bundledAtlasPng = (atlas: BundledAtlas): Buffer =>
  readFileSync(new URL(`../../node_modules/@nerima-games/mc-render/dist/assets/${atlas}/atlas.png`, import.meta.url))

/** Both atlases are served as `atlas-<hash>.png`, so the one to block is told apart by its bytes. */
export const blockAtlas = async (page: Page, atlas: BundledAtlas): Promise<void> => {
  const blocked = bundledAtlasPng(atlas)
  await page.route(/\/atlas[^/]*\.png(?:\?.*)?$/u, async (route) => {
    const response = await route.fetch()
    if ((await response.body()).equals(blocked)) await route.abort()
    else await route.fulfill({ response })
  })
}

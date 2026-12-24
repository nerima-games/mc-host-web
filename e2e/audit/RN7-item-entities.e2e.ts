import { expect, test } from '@playwright/test'
import { blockAtlas } from '../helpers/atlas'
import { callQa } from '../helpers/qa'
import { startGameSession } from '../helpers/session'

type DropSnapshot = {
  readonly entities: ReadonlyArray<{ readonly id: string; readonly kind: string; readonly item?: string }>
  readonly renderedEntities: ReadonlyArray<{ readonly id: string; readonly kind: string; readonly itemId?: string }>
}

const DEATH_DROPS = ['oak_planks', 'potato', 'stone_pickaxe', 'torch']

// Untagged: the audit also needs the icon seen on screen, which nothing here observes yet.
test('dropped stacks reach the renderer with their own item', async ({ page }) => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-item-icon-atlas', 'loaded')

  const before = await callQa<DropSnapshot>(page, 'gameplay.snapshot')
  const existing = new Set(before.entities.map(({ id }) => id))
  await callQa(page, 'gameplay.seedLethalZombieEncounter')

  await expect.poll(async () => {
    const { entities, renderedEntities } = await callQa<DropSnapshot>(page, 'gameplay.snapshot')
    const rendered = new Map(renderedEntities.map(({ id, itemId }) => [id, itemId]))
    const drops = entities.filter(({ id, kind }) => kind === 'dropped_item' && !existing.has(id))
    return {
      simulated: drops.map(({ item }) => item).sort(),
      rendered: drops.map(({ id }) => rendered.get(id)).sort(),
    }
  }).toEqual({ simulated: DEATH_DROPS, rendered: DEATH_DROPS })
})

test('the game starts without item icons when their atlas cannot be loaded', async ({ page }) => {
  await blockAtlas(page, 'item-icons')
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-item-icon-atlas', 'unavailable')
})

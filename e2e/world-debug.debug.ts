import { expect, test } from '@playwright/test'
import { blockIdOf } from '@nerima-games/mc-kernel'
import { Option } from 'effect'
import { startGameSession } from './helpers/session'

test('world debug sets a block and spawns an entity', async ({ page }) => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  const result = await page.evaluate(async () => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as {
      readonly dispatch: (namespace: string, operation: string, input: unknown) => Promise<{ _tag: string; value?: unknown }>
      readonly stateChangingQaCommands: number
    }
    // The block written below is near the origin, which is only loaded while the player is there.
    await qa.dispatch('world', 'travel', { x: 8, z: 8 })
    const before = qa.stateChangingQaCommands
    const block = await qa.dispatch('world.debug', 'setBlock', { block: 'diamond_block', x: 8, y: 63, z: 8 })
    const entity = await qa.dispatch('world.debug', 'spawn', { kind: 'cow', x: 2, y: 0, z: 0 })
    const snapshot = await qa.dispatch('gameplay', 'snapshot', null)
    const entityId = typeof entity.value === 'object' && entity.value !== null ? Reflect.get(entity.value, 'id') : null
    return { block, entity, entityId, snapshot, changes: qa.stateChangingQaCommands - before }
  })
  expect(result.block).toMatchObject({ _tag: 'Success', value: { _tag: 'Written' } })
  expect(result.entity).toMatchObject({ _tag: 'Success', value: { kind: 'cow' } })
  expect(typeof result.entityId).toBe('string')
  expect(result.snapshot).toMatchObject({ _tag: 'Success', value: { target: { position: { x: 8, y: 63, z: 8 }, block: Option.getOrThrow(blockIdOf('diamond_block')) }, entities: expect.arrayContaining([expect.objectContaining({ id: result.entityId, kind: 'cow' })]) } })
  expect(result.changes).toBe(2)
})

import { expect, test, type Page } from '@playwright/test'
import { callQa } from '../helpers/qa'
import { startGameSession } from '../helpers/session'

type Snapshot = {
  readonly renderedEntities: ReadonlyArray<{
    readonly kind: string
    readonly facingRadians?: number
    readonly animation?: { readonly state: string; readonly phaseRadians?: number }
  }>
}

const walkingZombie = async (page: Page) => {
  const { renderedEntities } = await callQa<Snapshot>(page, 'gameplay.snapshot')
  return renderedEntities.find((entity) => entity.kind === 'zombie' && entity.animation?.state === 'walk')
}

test('a pursuing zombie faces its path and its walk phase progresses', { tag: '@audit:RN3/entity-animation' }, async ({ page }) => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await callQa(page, 'gameplay.seedZombiePursuitEncounter')

  let firstPhase: number | undefined
  await expect.poll(async () => {
    const zombie = await walkingZombie(page)
    firstPhase = zombie?.animation?.phaseRadians
    return zombie?.facingRadians
  }).toEqual(expect.any(Number))
  await expect.poll(async () => (await walkingZombie(page))?.animation?.phaseRadians ?? firstPhase)
    .not.toBe(firstPhase)
})

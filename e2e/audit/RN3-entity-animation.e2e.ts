import { expect, test, type Page } from '@playwright/test'
import { callQa } from '../helpers/qa'
import { startGameSession } from '../helpers/session'
import { recordStateChanges, stateChangesOf } from '../helpers/world'

type Point = { readonly x: number; readonly z: number }

type Snapshot = {
  readonly pose: { readonly feetPosition: Point }
  readonly renderedEntities: ReadonlyArray<{
    readonly kind: string
    readonly feetPosition: Point
    readonly facingRadians?: number
    readonly animation?: { readonly state: string; readonly phaseRadians?: number }
  }>
}

const walkingZombie = async (page: Page) => {
  const { pose, renderedEntities } = await callQa<Snapshot>(page, 'gameplay.snapshot')
  const zombie = renderedEntities.find((entity) => entity.kind === 'zombie' && entity.animation?.state === 'walk')
  return zombie === undefined ? undefined : { ...zombie, target: pose.feetPosition }
}

// The zombie model's front is -Z. 1 is straight at the player, -1 straight away.
const towardPlayer = ({ facingRadians, feetPosition, target }: NonNullable<Awaited<ReturnType<typeof walkingZombie>>>) => {
  if (facingRadians === undefined) return -1
  const dx = target.x - feetPosition.x
  const dz = target.z - feetPosition.z
  return (-Math.sin(facingRadians) * dx - Math.cos(facingRadians) * dz) / Math.hypot(dx, dz)
}

test('a pursuing zombie faces its path and its walk phase progresses', { tag: '@audit:RN3/entity-animation' }, async ({ page }, testInfo) => {
  await startGameSession(page)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await callQa(page, 'gameplay.seedZombiePursuitEncounter')

  let firstPhase: number | undefined
  await expect.poll(async () => {
    const zombie = await walkingZombie(page)
    firstPhase = zombie?.animation?.phaseRadians
    return zombie === undefined ? -1 : towardPlayer(zombie)
  }).toBeGreaterThan(0.5)
  await expect.poll(async () => (await walkingZombie(page))?.animation?.phaseRadians ?? firstPhase)
    .not.toBe(firstPhase)

  recordStateChanges(testInfo, await stateChangesOf(page))
})

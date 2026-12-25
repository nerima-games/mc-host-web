import { expect, type Page } from '@playwright/test'

type EntityWithBehaviour = { readonly behaviour: unknown }

// The QA entity snapshot carries no spawn origin, so natural spawns are told
// apart by what mx-gameplay stamps on them. Every natural spawn goes through
// `planSpawnAttemptsOnRoster`, which gives the new mob `initialBehaviourOfKind(kind)`,
// and for every kind the spawner can offer (HOSTILE_KINDS: creeper, enderman,
// zombie, skeleton, spider, zombified piglin, blaze; PASSIVE_MOB_KINDS: cow, pig,
// sheep, chicken) that is a `HostileMob` wrapper around the kind's own state
// (`EcosystemMob`, `Steady`, `Dormant`, or none for a zombie). Entities the QA
// fixtures spawn directly (for example the creeper in `seedMeleeDropEncounter`)
// have no behaviour, and dropped items carry `DroppedItem`.
//
// The tag is checked instead of the nested state so that a new mob kind with
// its own state tag is still recognised. A new spawnable kind whose
// `initialBehaviourOfKind` returns no wrapper would be counted as test-made and
// fail the roster assertions loudly; extend this predicate for it then.
export const isNaturallySpawnedMob = ({ behaviour }: EntityWithBehaviour): boolean =>
  typeof behaviour === 'object'
  && behaviour !== null
  && '_tag' in behaviour
  && behaviour._tag === 'HostileMob'

// Keeps every entity a test made itself (fixtures, drops) so unexpected
// entries still fail roster checks, and removes only the ecosystem's own mobs.
export const withoutNaturalMobs = <Entity extends EntityWithBehaviour>(
  entities: ReadonlyArray<Entity>,
): ReadonlyArray<Entity> => entities.filter((entity) => !isNaturallySpawnedMob(entity))

const STILL_FRAMES = 5

/** Waits until a reading stays the same over several frames, for example an item that has landed. */
export const untilStill = async (page: Page, read: () => Promise<unknown>): Promise<void> => {
  let last: { readonly frames: number; readonly value: string } | undefined
  await expect.poll(async () => {
    const frames = Number(await page.locator('body').getAttribute('data-frames'))
    if (last !== undefined && frames < last.frames + STILL_FRAMES) return false
    const value = JSON.stringify(await read())
    const still = last?.value === value
    last = { frames, value }
    return still
  }).toBe(true)
}

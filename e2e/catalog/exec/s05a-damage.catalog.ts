import { expect, type Page } from '@playwright/test'
import { EntityHealthPoints, FoodSaturation, blockIdOf, type BlockType, type ItemType } from '@nerima-games/mc-kernel'
import { DAMAGE_TYPE_DEFINITIONS, DAMAGE_TYPE_NAMES, type DamageTypeName } from '@nerima-games/mc-kernel/domain/damage-type'
import type { StatusEffectName } from '@nerima-games/mc-kernel/domain/status-effect'
import { HungerPoints } from '@nerima-games/mc-sim'
import { StatusEffectStateSchema } from '@nerima-games/mx-gameplay'
import { Option, Schema } from 'effect'

import { ensurePointerLock, lookAtPoint } from '../../drivers/navigate.ts'
import { callQa } from '../../helpers/qa'
import { test } from '../cases/measured.ts'
import { openSave, type CatalogScene } from './sky-scene'

const FLOOR_Y = 199
const NOON = 6000
const NIGHT = 0
const MIDDLE = { x: 8.5, y: FLOOR_Y + 1, z: 8.5 }

type Cause = {
  /** The cause the game records, in its own words. */
  readonly recorded: string
  /** The HUD's words for it; undefined when the HUD has none of its own. */
  readonly shown: string | undefined
  readonly blocks?: ReadonlyArray<readonly [number, number, number, BlockType]>
  readonly feetPosition?: CatalogScene['feetPosition']
  readonly item?: ItemType
  readonly effect?: StatusEffectName
  readonly mob?: { readonly kind: string; readonly z: number }
  readonly hunger?: number
  readonly act?: (page: Page) => Promise<void>
  /** Health the death test starts with. */
  readonly nearDeath?: number
  /** One hit only, so the first reading of health may already hold it. */
  readonly once?: true
  /** Why no death, or no share of the damage, can be judged. */
  readonly noDeath?: string
  readonly noShare?: string
}

const rightClick = async (page: Page): Promise<void> => {
  await page.mouse.down({ button: 'right' })
  await page.mouse.up({ button: 'right' })
}

const leaveFire = async (page: Page): Promise<void> => {
  await ensurePointerLock(page)
  await firstLoss(page)
  await page.keyboard.down('KeyW')
  await page.waitForTimeout(1000)
  await page.keyboard.up('KeyW')
}

const FIRE = [[8, FLOOR_Y, 8, 'netherrack'], [8, FLOOR_Y + 1, 8, 'fire']] as const

/** The damage types something in the game deals, and how to be hit by each. */
const CAUSES: Partial<Record<DamageTypeName, Cause>> = {
  fall: { recorded: 'fall', shown: '高いところから落ちました（15ブロック）', feetPosition: { ...MIDDLE, y: MIDDLE.y + 15 }, once: true },
  lava: { recorded: 'lava', shown: '溶岩に落ちました', blocks: [[8, FLOOR_Y + 1, 8, 'lava']] },
  cactus: {
    recorded: 'cactus',
    shown: 'サボテン',
    blocks: [[9, FLOOR_Y, 8, 'sand'], [9, FLOOR_Y + 1, 8, 'cactus']],
    // Half a player's width from the cactus.
    feetPosition: { ...MIDDLE, x: 8.7 },
  },
  drown: {
    recorded: 'drowning',
    shown: 'おぼれました',
    // Tall enough that buoyancy cannot lift the eyes out before the air is gone.
    blocks: Array.from({ length: 50 }, (_, index) => [8, FLOOR_Y + 1 + index, 8, 'water'] as const),
  },
  in_fire: { recorded: 'in_fire', shown: '焼けてしまいました', blocks: FIRE },
  on_fire: { recorded: 'on_fire', shown: '焼けてしまいました', blocks: FIRE, act: leaveFire, nearDeath: 5 },
  in_wall: { recorded: 'suffocation', shown: '窒息', blocks: [[8, FLOOR_Y + 1, 8, 'stone'], [8, FLOOR_Y + 2, 8, 'stone']] },
  starve: { recorded: 'starvation', shown: '空腹で力尽きました', hunger: 0 },
  out_of_world: { recorded: 'void', shown: '世界の外へ落ちました', feetPosition: { ...MIDDLE, y: -70 } },
  ender_pearl: {
    recorded: 'ender_pearl',
    shown: 'エンダーパール',
    item: 'ender_pearl',
    once: true,
    act: async (page) => {
      await page.keyboard.press('Digit1')
      await ensurePointerLock(page)
      await rightClick(page)
    },
  },
  mob_attack: { recorded: 'mob', shown: 'ゾンビに倒されました', mob: { kind: 'zombie', z: 6.5 } },
  arrow: { recorded: 'projectile', shown: 'スケルトンに倒されました', mob: { kind: 'skeleton', z: 1.5 } },
  player_explosion: {
    recorded: 'explosion',
    shown: '爆発に巻き込まれました',
    mob: { kind: 'creeper', z: 4.5 },
    once: true,
    noShare: 'the creeper chooses how far away it explodes, and the damage depends on that',
  },
  explosion: {
    recorded: 'explosion',
    shown: '爆発に巻き込まれました',
    item: 'flint_and_steel',
    blocks: [[8, FLOOR_Y + 1, 5, 'tnt']],
    once: true,
    act: async (page) => {
      await page.keyboard.press('Digit1')
      await ensurePointerLock(page)
      await lookAtPoint(page, { x: 8.5, y: FLOOR_Y + 1.5, z: 5.5 })
      await rightClick(page)
    },
    noShare: 'the damage of an explosion this close is more than the health there is to lose',
  },
  magic: { recorded: 'poison', shown: '毒', effect: 'poison', noDeath: 'poison stops at half a heart, and nothing else here deals this type' },
  wither: { recorded: 'wither', shown: '衰弱', effect: 'wither' },
}

const TIERS = ['iron', 'diamond', 'netherite'] as const
type Tier = (typeof TIERS)[number]
/** Points and toughness of a full set in Java Edition. */
const ARMOR = {
  iron: { points: 15, toughness: 0 },
  diamond: { points: 20, toughness: 8 },
  netherite: { points: 20, toughness: 12 },
} as const satisfies Record<Tier, { readonly points: number; readonly toughness: number }>
const PROTECTION_LEVELS = [0, 1, 2, 3, 4]
/** Protection does nothing against these in Java Edition. */
const IGNORES_PROTECTION: ReadonlySet<DamageTypeName> = new Set(['starve', 'out_of_world', 'generic_kill', 'sonic_boom'])

const worn = (tier: Tier, protection: number): NonNullable<CatalogScene['equipment']> => {
  const piece = (name: 'helmet' | 'chestplate' | 'leggings' | 'boots') => ({ item: `${tier}_${name}` as const, enchantments: { protection } })
  return { head: piece('helmet'), chest: piece('chestplate'), legs: piece('leggings'), feet: piece('boots') }
}

/** Java Edition's damage after a full set of armour whose every piece carries Protection. */
const damageThrough = (type: DamageTypeName, damage: number, tier: Tier, protection: number): number => {
  const { points, toughness } = ARMOR[tier]
  const armor = DAMAGE_TYPE_DEFINITIONS[type].armorReduces
    ? Math.min(20, Math.max(points / 5, points - (4 * damage) / (toughness + 8)))
    : 0
  const enchantment = IGNORES_PROTECTION.has(type) ? 0 : Math.min(20, 4 * protection)
  return damage * (1 - armor / 25) * (1 - enchantment / 25)
}

const open = async (page: Page, cause: Cause, health: number, equipment?: CatalogScene['equipment']): Promise<void> => {
  const id = (block: BlockType): number => Option.getOrThrow(blockIdOf(block))
  const floor = Array.from({ length: 256 }, (_, index) => [index % 16, FLOOR_Y, Math.floor(index / 16), id('stone')] as const)
  await openSave(page, cause.item === undefined ? [] : [{ item: cause.item }], {
    blocks: [...floor, ...(cause.blocks ?? []).map(([x, y, z, block]) => [x, y, z, id(block)] as const)],
    feetPosition: cause.feetPosition ?? MIDDLE,
    ticks: cause.mob === undefined ? NOON : NIGHT,
    // Only here does hunger take the last half heart.
    ...(cause.hunger === 0 ? { difficulty: 'hard' as const } : {}),
    vitals: {
      healthPoints: EntityHealthPoints(health),
      // Below 18, so that no health comes back while the test counts it.
      hungerPoints: HungerPoints(cause.hunger ?? 17),
      saturation: FoodSaturation(0),
    },
    statusEffects: Schema.decodeUnknownSync(StatusEffectStateSchema)({
      effects: cause.effect === undefined ? [] : [{ type: cause.effect, amplifier: 0, remainingSecs: 600, pulseClockSecs: 0 }],
    }),
    mobs: cause.mob === undefined ? [] : [{
      id: 'catalog-mob',
      kind: cause.mob.kind,
      feetPosition: { ...MIDDLE, z: cause.mob.z },
      healthPoints: 20,
    }],
    ...(equipment === undefined ? {} : { equipment }),
  })
}

type Vitals = { readonly vitals: { readonly healthPoints: number; readonly lastDamageCause?: string | null } }
const vitals = async (page: Page): Promise<Vitals['vitals']> => (await callQa<Vitals>(page, 'gameplay.snapshot')).vitals

/** The health lost between the two closest readings that differ, `from` being the first of them when it is known. */
const firstLoss = async (page: Page, from?: number): Promise<number> => {
  let before = from ?? (await vitals(page)).healthPoints
  let loss = 0
  await expect.poll(async () => {
    const { healthPoints } = await vitals(page)
    loss = before - healthPoints
    before = healthPoints
    return loss
  }, { message: 'the player loses health', intervals: [50], timeout: 60_000 }).toBeGreaterThan(0)
  return loss
}

const lossFrom = async (page: Page, cause: Cause, equipment?: CatalogScene['equipment']): Promise<number> => {
  await open(page, cause, 20, equipment)
  const snapshot = await callQa<{
    readonly inventory: {
      readonly equipment: Readonly<Record<string, {
        readonly item: string
        readonly components?: { readonly enchantments?: Readonly<Record<string, number>> }
      } | null>>
    }
  }>(page, 'gameplay.snapshot')
  for (const slot of ['head', 'chest', 'legs', 'feet'] as const) {
    const expected = equipment?.[slot]
    const actual = snapshot.inventory.equipment[slot]
    expect(actual?.item ?? null, `${slot} equipment`).toBe(expected?.item ?? null)
    expect(actual?.components?.enchantments?.['minecraft:protection'] ?? 0, `${slot} Protection`)
      .toBe(expected?.enchantments?.protection ?? 0)
  }
  await cause.act?.(page)
  return firstLoss(page, cause.once === true ? 20 : undefined)
}

const UNREACHABLE = 'not checked: nothing in a single-player world is known to deal this damage type'

for (const type of DAMAGE_TYPE_NAMES) {
  const cause = CAUSES[type]

  test(`t2/G-09 ${type} kills and says so`, { tag: '@catalog:t2/G-09' }, async ({ page }) => {
    test.skip(cause === undefined, UNREACHABLE)
    test.skip(cause?.noDeath !== undefined, `not checked: ${cause?.noDeath ?? ''}`)
    await open(page, cause!, cause!.nearDeath ?? 1)
    await cause!.act?.(page)
    await expect.poll(async () => (await vitals(page)).healthPoints, { message: 'the player dies', timeout: 60_000 }).toBe(0)
    expect((await vitals(page)).lastDamageCause).toBe(cause!.recorded)
    const line = page.locator('#hud-root [data-mx-ui="death-cause"]')
    await expect(line).toBeVisible()
    if (cause!.shown === undefined) await expect(line, 'the cause has words of its own').not.toContainText('不明な原因')
    else await expect(line).toContainText(cause!.shown)
  })

  if (cause === undefined || cause.noShare !== undefined) {
    test(`t3/X-06 ${type} through armour`, { tag: '@catalog:t3/X-06' }, () => {
      test.skip(true, cause?.noShare === undefined ? UNREACHABLE : `not checked: ${cause.noShare}`)
    })
    continue
  }
  // Without armour there is nothing to carry Protection, so the bare player is the one reading the sets are held against.
  for (const tier of TIERS) {
    test(`t3/X-06 ${type} through ${tier} armour at Protection 0 to 4`, { tag: '@catalog:t3/X-06' }, async ({ page }) => {
      const bare = await lossFrom(page, cause)
      for (const protection of PROTECTION_LEVELS) {
        const loss = await lossFrom(page, cause, worn(tier, protection))
        expect.soft(loss, `Protection ${String(protection)}, ${String(bare)} without armour`)
          .toBeCloseTo(damageThrough(type, bare, tier, protection), 3)
      }
    })
  }
}

test('t2/G-09 captions of damage', { tag: '@catalog:t2/G-09' }, () => {
  test.skip(true, 'not checked: whether a caption names the sound of each damage type has no judge here')
})

import { Result } from 'effect'
import { ITEM_TYPES, RepairCost, storedEnchantmentsComponent, type ItemType } from '@nerima-games/mc-kernel'
import { AnvilCustomName, AnvilEnchantmentId, durabilityForItem, enchantmentAppliesTo, planVanillaAnvil, type AnvilItemPayload } from '@nerima-games/mc-sim'
import { enchantedItemFromAnvilOutput } from '@nerima-games/mc-server/shared'
import { miningToolForItem } from '@nerima-games/mx-gameplay'
import { enchantedItemWithLevels, enchantmentsOf, withEnchantments } from './enchanted-item-state'
import { storedEnchantmentsOf } from './stored-enchantments'
import { withCount, type HeldItem } from './slot-moves'

const UNBREAKING_TOOLS: ReadonlySet<ItemType> = new Set([
  'wooden_pickaxe', 'stone_pickaxe', 'iron_pickaxe', 'diamond_pickaxe',
  'wooden_sword', 'stone_sword', 'iron_sword', 'diamond_sword', 'bow', 'shield',
])
const always = (): boolean => true
const WORKING_ENCHANTMENTS: ReadonlyMap<string, (item: ItemType) => boolean> = new Map([
  ['bane_of_arthropods', always], ['blast_protection', always],
  ['efficiency', (item: ItemType) => miningToolForItem(item).category !== 'none'],
  ['feather_falling', always], ['fire_aspect', always], ['fire_protection', always],
  ['fortune', always], ['knockback', always], ['looting', always],
  ['mending', (item: ItemType) => durabilityForItem(item) !== null], ['power', always],
  ['projectile_protection', always], ['protection', always], ['sharpness', always],
  ['smite', always], ['thorns', always],
  ['unbreaking', (item: ItemType) => UNBREAKING_TOOLS.has(item) || enchantmentAppliesTo('protection', item)],
])
const allWorkOn = (enchantments: AnvilItemPayload['enchantments'], item: ItemType): boolean =>
  enchantments.every(({ id }) => enchantmentAppliesTo(id, item) && WORKING_ENCHANTMENTS.get(id)?.(item) === true)
const enchantmentsKey = (enchantments: AnvilItemPayload['enchantments']): string =>
  JSON.stringify(enchantments.map(({ id, level }) => `${id}=${String(level)}`).sort())
const incompatible = (): { plan: Extract<ReturnType<typeof planVanillaAnvil>, { ok: false }> } =>
  ({ plan: { ok: false, reason: 'incompatible-input', issues: [] } })

const payload = (item: HeldItem): AnvilItemPayload | undefined => {
  const enchantments = item.stack.item === 'enchanted_book' ? storedEnchantmentsOf(item.stack) : enchantmentsOf(item.stack)
  const ids = Result.all(enchantments.map(({ id, level }) => Result.map(AnvilEnchantmentId(id), (value) => ({ id: value, level }))))
  const name = item.name === undefined ? Result.succeed(null) : AnvilCustomName(item.name)
  if (Result.isFailure(ids) || Result.isFailure(name)) return undefined
  return { item: item.stack.item, durability: item.stack.durability ?? null, enchantments: ids.success,
    customName: name.success, repairCost: item.stack.components.repairCost ?? 0 }
}

export const planWorkstationAnvil = (left: HeldItem | undefined, right: HeldItem | undefined, name: string): { plan: ReturnType<typeof planVanillaAnvil> } | undefined => {
  if (left === undefined) return undefined
  const primary = payload(left)
  const secondary = right === undefined ? undefined : payload(right)
  const rename = name.trim() === '' ? Result.succeed(null) : AnvilCustomName(name.trim())
  if (primary === undefined || (right !== undefined && secondary === undefined) || Result.isFailure(rename)) return undefined
  if (secondary !== undefined && primary.item !== 'enchanted_book') {
    const added = secondary.enchantments.filter(({ id }) => !primary.enchantments.some((existing) => existing.id === id))
    if (!allWorkOn(added, primary.item)) return incompatible()
  }
  const plan = planVanillaAnvil({ left: primary, right: right === undefined || secondary === undefined ? null : { payload: secondary, count: right.stack.count }, rename: rename.success, experienceLevels: 0 })
  if (plan.ok && secondary !== undefined && primary.item !== 'enchanted_book') {
    const changed = plan.output.enchantments.filter(({ id, level }) =>
      primary.enchantments.find((existing) => existing.id === id)?.level !== level)
    const unsupportedChanged = changed.some((enchantment) => !allWorkOn([enchantment], primary.item))
    const workingChanged = changed.some((enchantment) => allWorkOn([enchantment], primary.item))
    const repaired = (plan.output.durability?.current ?? 0) > (primary.durability?.current ?? 0)
    if (unsupportedChanged && !workingChanged && !repaired && plan.output.customName === primary.customName) return incompatible()
  }
  if (plan.ok && secondary?.item === 'enchanted_book') {
    if (enchantmentsKey(primary.enchantments) === enchantmentsKey(plan.output.enchantments)) return incompatible()
    if (primary.item === 'enchanted_book' && !ITEM_TYPES.some((item) => allWorkOn(plan.output.enchantments, item))) return incompatible()
  }
  return { plan }
}

export const anvilOutput = (left: HeldItem, output: Extract<ReturnType<typeof planVanillaAnvil>, { ok: true }>['output']): HeldItem | undefined => {
  const raw = enchantedItemFromAnvilOutput(output)
  const enchantments = raw === undefined ? undefined : enchantedItemWithLevels(raw)
  const cost = RepairCost.result(output.repairCost)
  const single = withCount(left, left.stack.count)
  if (single === undefined || (output.enchantments.length > 0 && (enchantments === undefined || Result.isFailure(enchantments))) || Result.isFailure(cost)) return undefined
  const levels = enchantments !== undefined && Result.isSuccess(enchantments) ? enchantments.success.enchantments : []
  let stack = { ...single.stack, components: { ...single.stack.components, repairCost: cost.success },
    ...(output.durability === null ? {} : { durability: output.durability }) }
  if (output.item === 'enchanted_book') {
    const stored = storedEnchantmentsComponent(Object.fromEntries(levels.map(({ id, level }) => [`minecraft:${id}`, level])))
    if (Result.isFailure(stored)) return undefined
    stack = { ...stack, components: { ...stack.components, storedEnchantments: stored.success } }
  } else stack = withEnchantments(stack, levels)
  return { stack, name: output.customName ?? undefined }
}

import { Result } from 'effect'
import { RepairCost, storedEnchantmentsComponent } from '@nerima-games/mc-kernel'
import { AnvilCustomName, AnvilEnchantmentId, planVanillaAnvil, type AnvilItemPayload } from '@nerima-games/mc-sim'
import { enchantedItemFromAnvilOutput } from '@nerima-games/mc-server/shared'
import { enchantedItemWithLevels, enchantmentsOf, withEnchantments } from './enchanted-item-state'
import { storedEnchantmentsOf } from './stored-enchantments'
import { withCount, type HeldItem } from './slot-moves'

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
  return { plan: planVanillaAnvil({ left: primary, right: right === undefined || secondary === undefined ? null : { payload: secondary, count: right.stack.count }, rename: rename.success, experienceLevels: 0 }) }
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

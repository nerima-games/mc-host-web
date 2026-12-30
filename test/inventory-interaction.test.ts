import { Effect, Result } from 'effect'
import { describe, expect, it } from 'vitest'
import {
  emptyInventory,
  itemStack,
  makeInventoryService,
  type CraftGrid,
  type Inventory,
  type InventoryClick,
  type InventoryClickResult,
  type RecipeMatch,
  type RecipeMatchContext,
} from '@nerima-games/mc-sim'
import {
  itemComponentPatch,
  RecipeGridDimension,
  RecipeId,
  RecipeStationTag,
  shapelessRecipe,
  type ItemType,
} from '@nerima-games/mc-kernel'

import {
  createInventoryInteraction,
  type InventoryInteractionController,
} from '../apps/web/inventory-interaction'

// Fixture literals are in-range stack counts. Expected stacks are full mc-kernel
// `ItemStack` values (`item`, `count`, `components`): the carried stack is
// `InventoryCarriedStack = Inv.ItemStack & { durability? }`
// (@nerima-games/mc-sim@0.11.1 dist/application/inventory-interaction.d.ts) and
// crafting draft cells come from `splitItemStack`, whose `ItemStack` carries
// `components` (@nerima-games/mc-kernel@0.17.0 dist/domain/item/item-stack.d.ts).
const stackOf = (item: ItemType, count: number) => Result.getOrThrow(itemStack(item, count))

// A stack whose components differ from the item defaults, so preservation is observable.
const repairedLogs = Result.getOrThrow(itemStack('oak_log', 2, {
  componentPatch: Result.getOrThrow(itemComponentPatch({ 'minecraft:repair_cost': 3 })),
}))

const planksRecipe = Result.getOrThrow(
  shapelessRecipe(RecipeId('oak_planks'), ['oak_log'], stackOf('oak_planks', 4)),
)

const logs: Inventory = {
  slots: [stackOf('oak_log', 4), undefined],
}

const noMatch: RecipeMatch = { _tag: 'NoMatch' }

const makeService = (options: {
  readonly inventory?: Inventory
  readonly preview?: RecipeMatch
  readonly previews?: ReadonlyArray<RecipeMatch>
  readonly clickResult?: InventoryClickResult
  readonly addLeftover?: number
} = {}) => {
  const inventory = options.inventory ?? logs
  const addCalls: Array<{ readonly item: ItemType; readonly count: number }> = []
  const previewCalls: Array<CraftGrid> = []
  const previewContexts: Array<RecipeMatchContext | undefined> = []
  let previewIndex = 0
  return {
    inventory,
    addCalls,
    previewCalls,
    previewContexts,
    service: {
      add: (item: ItemType, count: number) => Effect.sync(() => {
        addCalls.push({ item, count })
        return options.addLeftover ?? 0
      }),
      click: (click: InventoryClick) =>
        Effect.succeed<InventoryClickResult>(
          options.clickResult ?? { _tag: 'NoChange', carried: click.carried },
        ),
      snapshot: Effect.succeed(inventory),
      previewCraft: (grid: CraftGrid, context?: RecipeMatchContext) =>
        Effect.sync((): RecipeMatch => {
          previewCalls.push(grid)
          previewContexts.push(context)
          return options.previews?.[previewIndex++] ?? options.preview ?? noMatch
        }),
    },
  }
}

const placeLog = (
  interaction: InventoryInteractionController,
  cell: number,
): void => {
  Effect.runSync(interaction.pickupInventoryItem(0))
  interaction.interactCraftingCell(cell)
}

describe('inventory interaction', () => {
  it('drafts four logs and previews a match without mutating canonical inventory', () => {
    const match: RecipeMatch = {
      _tag: 'Match',
      recipe: planksRecipe,
      output: stackOf('oak_planks', 4),
    }
    const fixture = makeService({ preview: match })
    const interaction = createInventoryInteraction(fixture.service)

    for (let cell = 0; cell < 4; cell += 1) placeLog(interaction, cell)
    const previewed = Effect.runSync(interaction.preview())

    expect(previewed.grid.cells).toEqual(
      Array.from({ length: 4 }, () => stackOf('oak_log', 1)),
    )
    expect(previewed.preview).toEqual(match)
    expect(fixture.previewCalls).toHaveLength(1)
    expect(fixture.inventory).toEqual(logs)
  })

  it('confirms an authoritative craft without invoking the local inventory service', () => {
    let dirtyCount = 0
    const fixture = makeService({ preview: noMatch })
    const interaction = createInventoryInteraction(fixture.service, {
      consumeCraftingGrid: true,
      onCrafted: () => { dirtyCount += 1 },
    })
    placeLog(interaction, 0)

    const result = Effect.runSync(interaction.confirmCraftOnce())

    expect(fixture.inventory).toEqual(logs)
    expect(fixture.previewCalls).toHaveLength(1)
    expect(result.grid.cells).toEqual([undefined, undefined, undefined, undefined])
    expect(result.preview).toEqual(noMatch)
    expect(dirtyCount).toBe(1)
  })

  it('configures a 3x3 grid without changing canonical carried inventory or dirty state', () => {
    let dirtyCount = 0
    const fixture = makeService({
      clickResult: { _tag: 'PickedUp', carried: stackOf('stone', 2) },
    })
    const interaction = createInventoryInteraction(fixture.service, {
      onInventoryChanged: () => { dirtyCount += 1 },
    })
    Effect.runSync(interaction.clickInventoryItem(0, 'left'))
    placeLog(interaction, 0)
    Effect.runSync(interaction.preview())
    const dirtyBeforeConfigure = dirtyCount

    const configured = interaction.configureGrid(RecipeGridDimension(3), RecipeGridDimension(3))

    expect(configured).toEqual({
      inventoryCarried: stackOf('stone', 2),
      carried: undefined,
      grid: {
        width: 3,
        height: 3,
        cells: Array.from({ length: 9 }, () => undefined),
      },
      preview: undefined,
      status: undefined,
    })
    expect(dirtyCount).toBe(dirtyBeforeConfigure)
    expect(fixture.addCalls).toHaveLength(0)
  })

  it('uses the configured cell count for interaction boundaries and craft previews', () => {
    const fixture = makeService()
    const interaction = createInventoryInteraction(fixture.service)
    interaction.configureGrid(RecipeGridDimension(3), RecipeGridDimension(3))
    Effect.runSync(interaction.pickupInventoryItem(0))

    const placed = interaction.interactCraftingCell(8)
    const unchanged = interaction.interactCraftingCell(9)
    Effect.runSync(interaction.preview())

    expect(placed.grid.cells[8]).toEqual(stackOf('oak_log', 1))
    expect(unchanged).toEqual(placed)
    expect(fixture.previewCalls[0]).toMatchObject({ width: 3, height: 3 })
    expect(fixture.previewCalls[0]?.cells).toHaveLength(9)
  })

  it('sends the crafting table station for a 3x3 grid and no station for the 2x2 grid', () => {
    const craftingTable = { station: RecipeStationTag('crafting_table') }

    const tableFixture = makeService({ preview: noMatch })
    const tableInteraction = createInventoryInteraction(tableFixture.service)
    tableInteraction.configureGrid(RecipeGridDimension(3), RecipeGridDimension(3))
    placeLog(tableInteraction, 0)
    Effect.runSync(tableInteraction.preview())
    Effect.runSync(tableInteraction.confirmCraftOnce())

    expect(tableFixture.previewContexts).toEqual([craftingTable, craftingTable])

    const fixture = makeService({ preview: noMatch })
    const interaction = createInventoryInteraction(fixture.service)
    placeLog(interaction, 0)
    Effect.runSync(interaction.preview())
    Effect.runSync(interaction.confirmCraftOnce())

    expect(fixture.previewContexts).toEqual([undefined, undefined])
  })

  it('resets all transient state on close', () => {
    const fixture = makeService({ preview: noMatch })
    const interaction = createInventoryInteraction(fixture.service)
    placeLog(interaction, 0)
    Effect.runSync(interaction.pickupInventoryItem(0))
    Effect.runSync(interaction.preview())

    const closed = Effect.runSync(interaction.close())

    expect(closed).toEqual({
      inventoryCarried: undefined,
      carried: undefined,
      grid: {
        width: 2,
        height: 2,
        cells: [undefined, undefined, undefined, undefined],
      },
      preview: undefined,
      status: undefined,
    })
  })

  it('uses canonical left-click pickup, placement, merging, and swapping', () => {
    const initial: Inventory = {
      slots: [
        stackOf('stone', 60),
        stackOf('stone', 10),
        stackOf('dirt', 7),
        ...emptyInventory().slots.slice(3),
      ],
    }
    const service = Effect.runSync(makeInventoryService(initial))
    const interaction = createInventoryInteraction(service)

    expect(Effect.runSync(interaction.clickInventoryItem(1, 'left')).inventoryCarried)
      .toEqual(stackOf('stone', 10))
    expect(Effect.runSync(interaction.clickInventoryItem(0, 'left')).inventoryCarried)
      .toEqual(stackOf('stone', 6))
    expect(Effect.runSync(service.snapshot).slots[0]).toEqual(stackOf('stone', 64))

    expect(Effect.runSync(interaction.clickInventoryItem(2, 'left')).inventoryCarried)
      .toEqual(stackOf('dirt', 7))
    expect(Effect.runSync(service.snapshot).slots[2]).toEqual(stackOf('stone', 6))

    expect(Effect.runSync(interaction.clickInventoryItem(3, 'left')).inventoryCarried)
      .toBeUndefined()
    expect(Effect.runSync(service.snapshot).slots[3]).toEqual(stackOf('dirt', 7))
  })

  it('uses canonical right-click half pickup and one-item placement', () => {
    const initial: Inventory = {
      slots: [stackOf('stone', 5), ...emptyInventory().slots.slice(1)],
    }
    const service = Effect.runSync(makeInventoryService(initial))
    const interaction = createInventoryInteraction(service)

    expect(Effect.runSync(interaction.clickInventoryItem(0, 'right')).inventoryCarried)
      .toEqual(stackOf('stone', 3))
    expect(Effect.runSync(service.snapshot).slots[0]).toEqual(stackOf('stone', 2))

    expect(Effect.runSync(interaction.clickInventoryItem(1, 'right')).inventoryCarried)
      .toEqual(stackOf('stone', 2))
    expect(Effect.runSync(service.snapshot).slots[1]).toEqual(stackOf('stone', 1))
  })

  it('notifies the complete inventory transition after a successful click', () => {
    const result: InventoryClickResult = { _tag: 'PickedUp', carried: stackOf('stone', 2) }
    const fixture = makeService({ clickResult: result })
    const transitions: Array<unknown> = []
    const interaction = createInventoryInteraction(fixture.service, {
      onInventoryTransition: (transition) => { transitions.push(transition) },
    })

    Effect.runSync(interaction.clickInventoryItem(0, 'left'))

    expect(transitions).toEqual([{
      slotIndex: 0,
      slotBefore: stackOf('oak_log', 4),
      carriedBefore: undefined,
      result,
    }])
  })

  it.each(['NoChange', 'InvalidSlot', 'InvalidCount'] as const)(
    'does not notify an inventory transition after %s',
    (failureTag) => {
      const fixture = makeService({
        clickResult: { _tag: failureTag, carried: undefined },
      })
      const transitions: Array<unknown> = []
      const interaction = createInventoryInteraction(fixture.service, {
        onInventoryTransition: (transition) => { transitions.push(transition) },
      })

      Effect.runSync(interaction.clickInventoryItem(0, 'left'))

      expect(transitions).toEqual([])
    },
  )

  it('keeps the current carried stack when an inventory click fails', () => {
    const fixture = makeService()
    let clickCount = 0
    const interaction = createInventoryInteraction({
      ...fixture.service,
      click: () => Effect.sync(() => {
        clickCount += 1
        return clickCount === 1
          ? { _tag: 'PickedUp' as const, carried: stackOf('stone', 2) }
          : { _tag: 'NoChange' as const, carried: undefined }
      }),
    })
    Effect.runSync(interaction.clickInventoryItem(0, 'left'))
    const beforeFailure = interaction.state()

    const afterFailure = Effect.runSync(interaction.clickInventoryItem(0, 'left'))

    expect(afterFailure.inventoryCarried).toEqual(beforeFailure.inventoryCarried)
    expect(afterFailure).toEqual(beforeFailure)
  })

  it('rejects an inventory click in preflight without calling the service', () => {
    const fixture = makeService()
    let clickCount = 0
    const preflights: Array<unknown> = []
    const interaction = createInventoryInteraction({
      ...fixture.service,
      click: () => Effect.sync(() => {
        clickCount += 1
        return { _tag: 'PickedUp' as const, carried: stackOf('stone', 2) }
      }),
    }, {
      canInventoryClick: (transition) => {
        preflights.push(transition)
        return false
      },
    })
    const before = interaction.state()

    const rejected = Effect.runSync(interaction.clickInventoryItem(0, 'left'))

    expect(preflights).toEqual([{
      slotIndex: 0,
      slotBefore: stackOf('oak_log', 4),
      carriedBefore: undefined,
    }])
    expect(clickCount).toBe(0)
    expect(rejected).toEqual(before)
  })

  it('restores carried inventory through a successful close transition', () => {
    const initial: Inventory = {
      slots: [stackOf('stone', 3), ...emptyInventory().slots.slice(1)],
    }
    const service = Effect.runSync(makeInventoryService(initial))
    const transitions: Array<unknown> = []
    const interaction = createInventoryInteraction(service, {
      onInventoryTransition: (transition) => { transitions.push(transition) },
    })
    Effect.runSync(interaction.clickInventoryItem(0, 'left'))

    const closed = Effect.runSync(interaction.close())

    expect(closed.inventoryCarried).toBeUndefined()
    expect(Effect.runSync(service.snapshot).slots[0]).toEqual(stackOf('stone', 3))
    expect(transitions.at(-1)).toEqual({
      slotIndex: 0,
      slotBefore: undefined,
      carriedBefore: stackOf('stone', 3),
      result: { _tag: 'Placed', carried: undefined },
    })
  })

  it('returns a real carried stack before creating a one-item crafting draft', () => {
    const initial: Inventory = {
      slots: [stackOf('oak_log', 4), ...emptyInventory().slots.slice(1)],
    }
    const service = Effect.runSync(makeInventoryService(initial))
    const interaction = createInventoryInteraction(service)

    Effect.runSync(interaction.clickInventoryItem(0, 'left'))
    const drafted = Effect.runSync(interaction.interactCraftingCellFromInventory(0))

    expect(drafted.inventoryCarried).toBeUndefined()
    expect(drafted.grid.cells[0]).toEqual(stackOf('oak_log', 1))
    expect(Effect.runSync(service.snapshot).slots[0]).toEqual(stackOf('oak_log', 4))
  })

  it('returns carried metadata to the actual accepted slot before crafting', () => {
    const initial: Inventory = {
      slots: [
        stackOf('stone', 60),
        stackOf('stone', 3),
        ...emptyInventory().slots.slice(2),
      ],
    }
    const service = Effect.runSync(makeInventoryService(initial))
    const slotNames = new Map<number, string>([[0, 'first'], [1, 'second']])
    let carriedName: string | undefined
    const interaction = createInventoryInteraction(service, {
      canInventoryClick: ({ slotIndex, slotBefore, carriedBefore }) =>
        carriedBefore === undefined || slotBefore === undefined ||
        slotBefore.item !== carriedBefore.item || slotNames.get(slotIndex) === carriedName,
      onInventoryTransition: ({ slotIndex, slotBefore, result }) => {
        const slotName = slotNames.get(slotIndex)
        if (result._tag === 'PickedUp') {
          carriedName = slotName
          if (result.carried?.count === slotBefore?.count) slotNames.delete(slotIndex)
        } else if (result._tag === 'Placed' || result._tag === 'Merged') {
          if (carriedName === undefined) slotNames.delete(slotIndex)
          else slotNames.set(slotIndex, carriedName)
          if (result.carried === undefined) carriedName = undefined
        }
      },
    })

    Effect.runSync(interaction.clickInventoryItem(1, 'left'))
    const drafted = Effect.runSync(interaction.interactCraftingCellFromInventory(0))

    expect(Effect.runSync(service.snapshot).slots[0]).toEqual(stackOf('stone', 60))
    expect(Effect.runSync(service.snapshot).slots[1]).toEqual(stackOf('stone', 3))
    expect(slotNames.get(0)).toBe('first')
    expect(slotNames.get(1)).toBe('second')
    expect(carriedName).toBeUndefined()
    expect(drafted.inventoryCarried).toBeUndefined()
    expect(drafted.grid.cells[0]).toEqual(stackOf('stone', 1))
  })

  it('returns a real carried stack to canonical inventory on close', () => {
    const initial: Inventory = {
      slots: [stackOf('stone', 3), ...emptyInventory().slots.slice(1)],
    }
    const service = Effect.runSync(makeInventoryService(initial))
    const interaction = createInventoryInteraction(service)

    Effect.runSync(interaction.clickInventoryItem(0, 'left'))
    const closed = Effect.runSync(interaction.close())

    expect(closed.inventoryCarried).toBeUndefined()
    expect(Effect.runSync(service.snapshot).slots[0]).toEqual(stackOf('stone', 3))
  })

  it('returns canonical carried inventory exactly once across consecutive closes', () => {
    let dirtyCount = 0
    const initial: Inventory = {
      slots: [stackOf('stone', 2), ...emptyInventory().slots.slice(1)],
    }
    const service = Effect.runSync(makeInventoryService(initial))
    const interaction = createInventoryInteraction(service, {
      onInventoryChanged: () => { dirtyCount += 1 },
    })
    Effect.runSync(interaction.clickInventoryItem(0, 'left'))

    const closed = Effect.runSync(interaction.close())
    const closedAgain = Effect.runSync(interaction.close())

    expect(Effect.runSync(service.snapshot).slots[0]).toEqual(stackOf('stone', 2))
    expect(closed.inventoryCarried).toBeUndefined()
    expect(closed.carried).toBeUndefined()
    expect(closed.grid.cells.every((cell) => cell === undefined)).toBe(true)
    expect(closedAgain.inventoryCarried).toBeUndefined()
    expect(dirtyCount).toBe(2)
  })

  it('preserves carried inventory when every return destination is rejected', () => {
    const initial: Inventory = {
      slots: [stackOf('stone', 2), ...emptyInventory().slots.slice(1)],
    }
    const service = Effect.runSync(makeInventoryService(initial))
    const interaction = createInventoryInteraction(service, {
      canInventoryClick: ({ carriedBefore }) => carriedBefore === undefined,
    })
    Effect.runSync(interaction.clickInventoryItem(0, 'left'))

    const closed = Effect.runSync(interaction.close())
    const configured = interaction.configureGrid(RecipeGridDimension(3), RecipeGridDimension(3))

    expect(Effect.runSync(service.snapshot).slots[0]).toBeUndefined()
    // mc-sim's `InventoryServiceApi.click` returns `InventoryClickResult.carried` as an
    // `InventoryCarriedStack`, which includes mc-kernel `ItemStack.components`
    // (@nerima-games/mc-sim@0.11.1 dist/application/inventory-interaction.d.ts).
    expect(closed.inventoryCarried).toEqual(stackOf('stone', 2))
    expect(configured.inventoryCarried).toEqual(stackOf('stone', 2))
    expect(configured.grid).toEqual({
      width: 3,
      height: 3,
      cells: Array.from({ length: 9 }, () => undefined),
    })
  })

  it('picks up an occupied cell and swaps it with a carried item', () => {
    const fixture = makeService({
      inventory: {
        slots: [
          stackOf('oak_log', 4),
          stackOf('stone', 2),
        ],
      },
    })
    const interaction = createInventoryInteraction(fixture.service)
    placeLog(interaction, 0)

    const pickedUp = interaction.interactCraftingCell(0)
    expect(pickedUp.carried).toEqual(stackOf('oak_log', 1))
    expect(pickedUp.grid.cells[0]).toBeUndefined()

    interaction.interactCraftingCell(0)
    Effect.runSync(interaction.pickupInventoryItem(1))
    const swapped = interaction.interactCraftingCell(0)
    expect(swapped.grid.cells[0]).toEqual(stackOf('stone', 1))
    expect(swapped.carried).toEqual(stackOf('oak_log', 1))
  })
  it('drafts one durable tool carried from the real inventory and keeps its components', () => {
    const pickaxe = stackOf('wooden_pickaxe', 1)
    const service = Effect.runSync(makeInventoryService({
      slots: [pickaxe, repairedLogs, ...emptyInventory().slots.slice(2)],
    }))
    const interaction = createInventoryInteraction(service)

    // mc-sim adds `durability` to a damageable carried stack on pickup
    // (@nerima-games/mc-sim@0.11.1 dist/application/inventory-service.js `click`).
    expect(Effect.runSync(interaction.clickInventoryItem(0, 'left')).inventoryCarried)
      .toHaveProperty('durability')
    const toolDrafted = Effect.runSync(interaction.interactCraftingCellFromInventory(0))

    expect(toolDrafted.inventoryCarried).toBeUndefined()
    expect(toolDrafted.grid.cells[0]).toEqual(pickaxe)
    expect(toolDrafted.grid.cells[0]?.components).toEqual(pickaxe.components)
    expect(Effect.runSync(service.snapshot).slots[0]).toEqual(pickaxe)

    Effect.runSync(interaction.clickInventoryItem(1, 'left'))
    const logDrafted = Effect.runSync(interaction.interactCraftingCellFromInventory(1))

    expect(logDrafted.grid.cells[1]).toEqual({ ...repairedLogs, count: 1 })
    expect(logDrafted.grid.cells[1]?.components).toEqual(repairedLogs.components)
    expect(logDrafted.grid.cells[1]?.components.repairCost).toBe(3)
    expect(Effect.runSync(service.snapshot).slots[1]).toEqual(repairedLogs)
  })

})

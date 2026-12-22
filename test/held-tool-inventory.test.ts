import { AngleRadians, BlockAxis, MapId, PositionAxis, position } from '@nerima-games/mc-kernel'
import { emptyPlayerStorage, itemStack, makeTimeService } from '@nerima-games/mc-sim'
import { getHeldToolView } from '@nerima-games/mx-gameplay'
import { Effect, Result } from 'effect'
import { describe, expect, it } from 'vitest'
import { projectHeldToolInventory } from '../apps/web/held-tool-inventory'

describe('held tool inventory projection', () => {
  it('observes exactly the item shown in each host hotbar slot', async () => {
    const slots = [...emptyPlayerStorage().inventory.slots]
    const map = Result.getOrThrow(itemStack('filled_map', 1))
    slots[0] = { ...map, components: { ...map.components, mapId: MapId(1) } }
    slots[8] = Result.getOrThrow(itemStack('spyglass', 1))
    slots[9] = Result.getOrThrow(itemStack('clock', 1))
    const original = [...slots]
    const time = await Effect.runPromise((await Effect.runPromise(makeTimeService())).snapshot)
    for (let selectedSlot = 0; selectedSlot < 9; selectedSlot += 1) {
      const projected = projectHeldToolInventory(slots, selectedSlot)
      const view = await Effect.runPromise(getHeldToolView({
        snapshot: Effect.succeed({
          ...projected, time, spyglass: { active: false },
          player: { dimension: 'overworld', position: position(PositionAxis(0), PositionAxis(70), PositionAxis(0)), yawRadians: AngleRadians(0) },
        }),
        getMap: () => Effect.succeed({ id: MapId(1), dimension: 'overworld', center: { x: BlockAxis(0), z: BlockAxis(0) }, scale: 0, pixels: [] }),
        getWorldSpawn: () => Effect.fail({ kind: 'unknown' }),
      }))
      expect(view.kind).toBe(selectedSlot === 0 ? 'map' : selectedSlot === 8 ? 'spyglass' : 'none')
      expect(projected.inventorySlots[selectedSlot + 27]).toEqual(slots[selectedSlot])
      expect(projected.inventorySlots[0]).toEqual(slots[9])
    }
    expect(slots).toEqual(original)
  })

  it('rejects an invalid selection or inventory size', () => {
    expect(() => projectHeldToolInventory(emptyPlayerStorage().inventory.slots, 9)).toThrow(RangeError)
    expect(() => projectHeldToolInventory([], 0)).toThrow(RangeError)
  })
})

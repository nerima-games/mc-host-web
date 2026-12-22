import { AngleRadians, BlockAxis, MapId, PositionAxis, position } from '@nerima-games/mc-kernel'
import { emptyPlayerStorage, itemStack, makeTimeService } from '@nerima-games/mc-sim'
import { getHeldToolView } from '@nerima-games/mx-gameplay'
import { Effect, Result } from 'effect'
import { describe, expect, it } from 'vitest'
import { hostHeldSlotIndex } from '../apps/web/held-tool-inventory'

describe('held tool inventory projection', () => {
  it('observes exactly the item shown in each host hotbar slot', async () => {
    const slots = [...emptyPlayerStorage().inventory.slots]
    const map = Result.getOrThrow(itemStack('filled_map', 1))
    slots[0] = { ...map, components: { ...map.components, mapId: MapId(1) } }
    slots[8] = Result.getOrThrow(itemStack('spyglass', 1))
    slots[27] = Result.getOrThrow(itemStack('clock', 1))
    const original = [...slots]
    const time = await Effect.runPromise((await Effect.runPromise(makeTimeService())).snapshot)
    for (let selectedSlot = 0; selectedSlot < 9; selectedSlot += 1) {
      const heldSlotIndex = hostHeldSlotIndex(selectedSlot)
      if (heldSlotIndex === undefined) throw new Error('Expected a valid host slot')
      const view = await Effect.runPromise(getHeldToolView({
        snapshot: Effect.succeed({
          inventorySlots: slots, heldSlotIndex, time, spyglass: { active: false },
          player: { dimension: 'overworld', position: position(PositionAxis(0), PositionAxis(70), PositionAxis(0)), yawRadians: AngleRadians(0) },
        }),
        getMap: () => Effect.succeed({ id: MapId(1), dimension: 'overworld', center: { x: BlockAxis(0), z: BlockAxis(0) }, scale: 0, pixels: [] }),
        getWorldSpawn: () => Effect.fail({ kind: 'unknown' }),
      }))
      expect(view.kind).toBe(selectedSlot === 0 ? 'map' : selectedSlot === 8 ? 'spyglass' : 'none')
      expect(heldSlotIndex).toBe(selectedSlot)
    }
    expect(slots).toEqual(original)
  })

  it('rejects selections outside the host hotbar', () => {
    for (const selection of [-1, 1.5, 9, 26, 27, 35, 36, NaN]) {
      expect(hostHeldSlotIndex(selection)).toBeUndefined()
    }
  })
})

// The saved server worlds in which X-10's commands are accepted: alice stands high in the air,
// where nothing else is, and what each command needs is placed within her reach.
import { BlockAxis, type ItemType } from '@nerima-games/mc-kernel'
import { INVENTORY_SLOT_COUNT } from '@nerima-games/mc-sim'
import { nearestStrongholdSite, NoiseSeed, STRONGHOLD_FLOOR_Y } from '@nerima-games/mc-worldgen'
import { Option } from 'effect'

import { WORLD, type ServerState } from './s12-wire'

type Stack = readonly [ItemType, number?]
type At = { readonly x: number; readonly y: number; readonly z: number }

const FEET: At = { x: 0.5, y: 200, z: 0.5 }
const NEAR: At = { x: 2, y: 200, z: 0 }
const stack = ([item, count = 1]: Stack) => ({ item, count, components: null })

/** Alice with `items` from her first, selected slot on, looking ahead or straight down. */
const alice = (items: ReadonlyArray<Stack>, at: At = FEET, pitchRadians = 0): ServerState => ({
  playerPositions: [{ player: 'alice', at, facing: { yawRadians: 0, pitchRadians } }],
  inventories: [{
    player: 'alice',
    state: {
      slots: Array.from({ length: INVENTORY_SLOT_COUNT }, (_, slot) => items[slot] === undefined ? null : stack(items[slot])),
      selectedSlot: 0,
    },
  }],
  // Enough experience for an anvil and an enchanting table.
  vitals: [{ player: 'alice', state: { health: 20, hunger: 20, experience: 10_000 } }],
})
const block = (name: string, at: At = NEAR) => ({ at, block: name })

const DOWN = -Math.PI / 2
const FLOOR = block('stone', { x: 0, y: 199, z: 0 })

/** The first frame cell of the portal room nearest the origin, as mc-worldgen's own frame offsets have it. */
const FRAME: At = (() => {
  const site = Option.getOrThrow(nearestStrongholdSite(NoiseSeed(0), BlockAxis(0), BlockAxis(0)))
  return { x: site.x - 1, y: STRONGHOLD_FLOOR_Y + 1, z: site.z - 2 }
})()

const night = { timeWeather: { timeOfDay: 13_000, weather: 'clear' } }
const sleeping = { ...alice([]), ...night, blocks: [block('bed')] }

/** A wither still charging, which bob can hit to move the wither revision. */
const wither: ServerState = {
  playerPositions: ['alice', 'bob'].map((player) => ({ player, at: FEET, facing: { yawRadians: 0, pitchRadians: 0 } })),
  wither: {
    nextWitherId: 1,
    nextSkullId: 0,
    withers: [{
      id: 'wither-1',
      dimension: WORLD,
      snapshot: {
        kind: 'wither',
        version: 1,
        state: { phase: 'charging', healthPoints: 300, chargeRemainingSecs: 10, feetPosition: { x: 2.5, y: 200, z: 0.5 }, velocity: { x: 0, y: 0, z: 0 } },
      },
      rangedCooldownSecs: 1,
      meleeCooldownSecs: 1,
      shotsFired: 0,
    }],
    skulls: [],
  },
}

export const SERVER_STATES: Readonly<Record<string, ServerState>> = {
  ContainerCommand: {
    ...alice([]),
    blocks: [block('chest')],
    containers: [{ containerId: 'overworld:2,200,0', kind: 'chest', slots: Array.from({ length: 27 }, () => null) }],
  },
  FurnaceCommand: {
    ...alice([['cobblestone']]),
    blocks: [block('furnace')],
    furnaces: [{
      furnaceId: '["overworld",2,200,0]', station: 'furnace', input: null, fuel: null, output: null,
      burnTicksRemaining: 0, burnTicksTotal: 0, cookTicks: 0,
    }],
  },
  VillagerTradeCommand: {
    ...alice([['cobblestone']]),
    villagerTrades: [{ villagerId: 'villager', offers: [{ offerId: 'offer', input: [stack(['cobblestone'])], output: stack(['stone']), uses: 0, maxUses: 5 }] }],
  },
  // A kind the server does not simulate, so that the revision stands still until the attack.
  EntityAttackCommand: {
    ...alice([]),
    entities: [{ _tag: 'living', entityId: 'target', entityType: 'armor_stand', at: NEAR, health: 20, maxHealth: 20 }],
  },
  EntityPickupCommand: { ...alice([]), entities: [{ _tag: 'item-drop', entityId: 'drop', at: NEAR, stack: stack(['stone']) }] },
  BowUseCommand: alice([['bow'], ['arrow', 8]]),
  IgniteTntCommand: { ...alice([['flint_and_steel']]), blocks: [block('tnt')] },
  EndPortalUseCommand: { ...alice([]), blocks: [block('end_portal')] },
  ThrowEyeOfEnderCommand: alice([['eye_of_ender', 2]]),
  InsertEyeIntoEndPortalFrameCommand: {
    ...alice([['eye_of_ender', 2]], { x: FRAME.x + 0.5, y: FRAME.y + 1, z: FRAME.z + 0.5 }),
    blocks: [block('end_portal_frame', FRAME)],
  },
  ToggleLeverCommand: { ...alice([]), blocks: [block('lever')] },
  EnderPearlCommand: alice([['ender_pearl', 2]]),
  BucketUseCommand: { ...alice([['water_bucket']], FEET, DOWN), blocks: [FLOOR] },
  VehicleUseCommand: { ...alice([['oak_boat']], FEET, DOWN), blocks: [FLOOR] },
  VehicleCommand: { ...alice([]), entities: [{ _tag: 'vehicle', entityId: 'boat', vehicleType: 'boat', at: NEAR, occupant: null }] },
  BrewingCommand: {
    ...alice([['water_bottle']]),
    blocks: [block('brewing_stand')],
    brewingStands: [{ at: NEAR, state: { bottles: [null, null, null], ingredient: null, fuel: null, fuelCharges: 0, brewProgressSecs: 0 } }],
  },
  DrinkPotionCommand: alice([['water_bottle']]),
  CraftingCommand: alice([['oak_log']]),
  AnvilCommand: { ...alice([['stone']]), blocks: [block('anvil')] },
  EnchantingCommand: { ...alice([['iron_boots'], ['lapis_lazuli', 3]]), blocks: [block('enchanting_table')] },
  SummonWither: {
    ...wither,
    blocks: [
      ...[[2, 198], [2, 199], [1, 199], [3, 199]].map(([x, y]) => block('soul_sand', { x: x!, y: y!, z: 0 })),
      ...[1, 2, 3].map((x) => block('wither_skeleton_skull', { x, y: 200, z: 0 })),
    ],
  },
  DamageWither: wither,
  EnterSleep: sleeping,
  LeaveSleep: sleeping,
}

import { Option } from 'effect'
import { blockIdOf, type BlockType } from '@nerima-games/mc-kernel'
import { INVENTORY_SLOT_COUNT } from '@nerima-games/mc-sim'
import { expect, type Page } from '@playwright/test'

import { callQa } from '../../helpers/qa'
import { lockOnCanvas, useTargetedBlock } from '../../helpers/screens'
import { test } from '../cases/measured'
import { openSave } from './sky-scene'
import { Client, WORLD, wire, withServer, type Message, type Point, type ServerState } from './s12-wire'

/**
 * Catalog case t2/M-04: twenty things a player does in multiplayer, each as the host, as a guest
 * and after reconnecting. The player is the game in a browser, driven by its keys and mouse only;
 * the verdict is what the server tells a second player, who is connected without a game.
 *
 * The server is a process of its own and gives nobody a special part, so the host is the player
 * who joined first and a guest one who joined a server somebody else was already on.
 */

const ROLES = ['host', 'guest', 'reconnected'] as const
type Role = (typeof ROLES)[number]

const PLAYER = 'alice'
const FEET: Point = { x: 8.5, y: 200, z: 8.5 }
/** The cell the player looks at when a case says so, and the free cell in front of it. */
const TARGET: Point = { x: 8, y: 200, z: 6 }
const IN_FRONT: Point = { x: 8, y: 200, z: 7 }
/** From the eyes to the lower half of the front of TARGET. */
const AT_TARGET = -0.64
const CHEST_SLOTS = 27
const SETTLE_MS = 10_000
const BOOT_MS = 60_000

type Stack = { readonly item: string; readonly count: number }
type Inventory = { readonly selectedSlot: number; readonly slots: ReadonlyArray<Stack | null> }
type Entity = { readonly _tag: string; readonly entityId: string; readonly health?: number; readonly occupant?: string | null }

const samePlace = (left: Point, right: Point): boolean => left.x === right.x && left.y === right.y && left.z === right.z

/** What the second player has been told since the operation began, and the server's state now. */
class Seen {
  private readonly messages: ReadonlyArray<Message>

  constructor(messages: ReadonlyArray<Message>) {
    this.messages = messages
  }

  all(tag: string): ReadonlyArray<Message> {
    return this.messages.filter((message) => message._tag === tag)
  }

  private latest(tag: string): Message {
    const message = this.all(tag).at(-1)
    if (message === undefined) throw new Error(`the server sent no ${tag}`)
    return message
  }

  private state<A>(field: 'inventories' | 'vitals'): A {
    const entries = this.latest('AuthoritativeSnapshot')[field] as ReadonlyArray<{ readonly player: string; readonly state: A }>
    const entry = entries.find(({ player }) => player === PLAYER)
    if (entry === undefined) throw new Error(`the server has no ${field} for ${PLAYER}`)
    return entry.state
  }

  get inventory(): Inventory {
    return this.state('inventories')
  }

  get hunger(): number {
    return this.state<{ readonly hunger: number }>('vitals').hunger
  }

  count(item: string): number {
    return this.inventory.slots.reduce((sum, stack) => sum + (stack?.item === item ? stack.count : 0), 0)
  }

  entity(entityId: string): Entity | undefined {
    return (this.latest('AuthoritativeSnapshot')['entities'] as ReadonlyArray<Entity> | undefined ?? [])
      .find((entity) => entity.entityId === entityId)
  }

  containerItem(): string | undefined {
    const [container] = this.latest('AuthoritativeSnapshot')['containers'] as ReadonlyArray<{ readonly slots: ReadonlyArray<Stack | null> }>
    return container?.slots[0]?.item
  }

  furnaceInput(): string | undefined {
    const [furnace] = this.latest('AuthoritativeSnapshot')['furnaces'] as ReadonlyArray<{ readonly input: Stack | null }>
    return furnace?.input?.item
  }

  holds(at: Point, block: BlockType): boolean {
    const blocks = this.latest('ReplicatedWorldSnapshot')['blocks'] as
      ReadonlyArray<{ readonly position: Point; readonly reading: { readonly block?: number } }>
    return blocks.find(({ position }) => samePlace(position, at))?.reading.block === Option.getOrThrow(blockIdOf(block))
  }

  leverIsOn(): boolean {
    const levers = this.all('WorldSnapshot').at(-1)?.['levers'] as ReadonlyArray<{ readonly at: Point; readonly active: boolean }> | undefined
    return levers?.some(({ at, active }) => active && samePlace(at, TARGET)) === true
  }

  /** Every pose the player was seen in. */
  get poses(): ReadonlyArray<{ readonly at: Point; readonly yaw: number }> {
    return this.all('PlayerMove')
      .filter((message) => message['player'] === PLAYER)
      .map((message) => ({ at: message['at'] as Point, yaw: (message['facing'] as { yawRadians: number }).yawRadians }))
  }
}

class Witness {
  private readonly client: Client
  private messages: Message[] = []

  constructor(client: Client) {
    this.client = client
  }

  async look(): Promise<Seen> {
    this.client.send(wire({ _tag: 'AuthoritativeResyncRequest', world: WORLD }))
    this.messages.push(...await this.client.barrier())
    return new Seen(this.messages)
  }

  /** Drops everything heard so far, so that only the operation can answer for what follows. */
  async begin(): Promise<Seen> {
    await this.look()
    this.messages = []
    return this.look()
  }
}

type Operation = {
  readonly name: string
  readonly hotbar?: ReadonlyArray<readonly [string, number]>
  readonly hunger?: number
  readonly pitch?: number
  readonly world?: ServerState
  readonly target?: string
  /** Performs the operation; `until` waits for `done` and tells whether it came. */
  readonly act: (page: Page, until: () => Promise<boolean>) => Promise<void>
  readonly done: (seen: Seen) => boolean
}

const holdKey = async (page: Page, key: string, until: () => Promise<unknown>): Promise<void> => {
  await page.keyboard.down(key)
  try {
    await until()
  } finally {
    await page.keyboard.up(key)
  }
}

const holdMouse = async (page: Page, button: 'left' | 'right', until: () => Promise<unknown>): Promise<void> => {
  await page.mouse.down({ button })
  try {
    await until()
  } finally {
    await page.mouse.up({ button })
  }
}

const OPERATIONS: ReadonlyArray<Operation> = [
  {
    name: 'walk',
    act: (page, until) => holdKey(page, 'KeyW', until),
    done: ({ poses }) => poses.some(({ at }) => at.z <= FEET.z - 1),
  },
  {
    name: 'jump',
    act: (page, until) => holdKey(page, 'Space', until),
    done: ({ poses }) => poses.some(({ at }) => at.y >= FEET.y + 0.4),
  },
  {
    name: 'turn',
    act: (page) => page.mouse.move(840, 360, { steps: 10 }),
    done: ({ poses }) => poses.some(({ yaw }) => Math.abs(yaw) >= 0.1),
  },
  {
    name: 'select a hotbar slot',
    hotbar: [['stone', 1]],
    act: (page) => page.keyboard.press('Digit3'),
    done: ({ inventory }) => inventory.selectedSlot === 2,
  },
  {
    name: 'break a block',
    target: 'dirt',
    pitch: AT_TARGET,
    act: (page, until) => holdMouse(page, 'left', until),
    done: (seen) => seen.holds(TARGET, 'air'),
  },
  {
    name: 'place a block',
    hotbar: [['cobblestone', 8]],
    target: 'stone',
    pitch: AT_TARGET,
    act: (page) => useTargetedBlock(page),
    done: (seen) => seen.holds(IN_FRONT, 'cobblestone') && seen.count('cobblestone') === 7,
  },
  {
    name: 'throw an item',
    hotbar: [['cobblestone', 8]],
    act: (page) => page.keyboard.press('KeyQ'),
    done: (seen) => seen.all('EntitySpawnDelta').some((message) => (message['entity'] as Entity)._tag === 'item-drop'),
  },
  {
    name: 'pick up an item',
    world: { entities: [{ _tag: 'item-drop', entityId: 'drop', at: { x: 8.5, y: 200, z: 4.5 }, stack: { item: 'cobblestone', count: 3, components: null } }] },
    act: (page, until) => holdKey(page, 'KeyW', until),
    done: (seen) => seen.count('cobblestone') === 3 && seen.entity('drop') === undefined,
  },
  {
    name: 'move a stack in the inventory',
    hotbar: [['cobblestone', 8]],
    act: async (page) => {
      const inventory = page.locator('#inventory-root')
      await page.keyboard.press('KeyE')
      await inventory.locator('[data-region="hotbar"] [data-slot-index="0"]').click()
      await inventory.locator('[data-region="main"] [data-slot-index="0"]').click()
    },
    done: ({ inventory }) => inventory.slots[0] === null && inventory.slots[9]?.count === 8,
  },
  {
    name: 'craft',
    hotbar: [['oak_planks', 4]],
    act: async (page) => {
      const inventory = page.locator('#inventory-root')
      await page.keyboard.press('KeyE')
      await inventory.locator('[data-region="hotbar"] [data-slot-index="0"]').click()
      for (const cell of [0, 2]) await inventory.locator(`[data-region="crafting-grid"] [data-slot-index="${String(cell)}"]`).click()
      await inventory.locator('[data-mx-ui="crafting-output"]').click()
    },
    done: (seen) => seen.count('stick') === 4 && seen.count('oak_planks') === 2,
  },
  {
    name: 'put an item in a chest',
    hotbar: [['cobblestone', 8]],
    target: 'chest',
    pitch: AT_TARGET,
    world: { containers: [{ containerId: 'overworld:8,200,6', kind: 'chest', slots: Array.from({ length: CHEST_SLOTS }, () => null) }] },
    act: async (page) => {
      await useTargetedBlock(page)
      const chest = page.locator('[data-mx-ui="chest-storage"]')
      await chest.locator('[data-region="player-hotbar"] [data-interaction-slot="0"]').click()
      await chest.locator('[data-region="chest"] [data-interaction-slot="0"]').click()
    },
    done: (seen) => seen.containerItem() === 'cobblestone' && seen.count('cobblestone') === 0,
  },
  {
    name: 'put an item in a furnace',
    hotbar: [['raw_iron', 1]],
    target: 'furnace',
    pitch: AT_TARGET,
    world: {
      furnaces: [{
        furnaceId: '["overworld",8,200,6]', station: 'furnace', input: null, fuel: null, output: null,
        burnTicksRemaining: 0, burnTicksTotal: 0, cookTicks: 0,
      }],
    },
    act: async (page) => {
      await useTargetedBlock(page)
      await page.locator('#inventory-root [data-furnace-slot="input"]').click()
    },
    done: (seen) => seen.furnaceInput() === 'raw_iron' && seen.count('raw_iron') === 0,
  },
  {
    name: 'eat',
    hotbar: [['bread', 2]],
    hunger: 10,
    act: (page, until) => holdMouse(page, 'right', until),
    done: (seen) => seen.hunger > 10 && seen.count('bread') < 2,
  },
  {
    name: 'attack a mob',
    pitch: -0.3,
    world: { entities: [{ _tag: 'living', entityId: 'mob', entityType: 'villager', at: { x: 8.5, y: 200, z: 6.5 }, health: 20, maxHealth: 20 }] },
    act: (page) => page.locator('#game-canvas').click(),
    done: (seen) => (seen.entity('mob')?.health ?? 0) < 20,
  },
  {
    name: 'shoot a bow',
    hotbar: [['bow', 1], ['arrow', 8]],
    pitch: 0.3,
    act: (page) => holdMouse(page, 'right', () => page.waitForTimeout(1_500)),
    done: (seen) => seen.count('arrow') === 7,
  },
  {
    name: 'empty a water bucket',
    hotbar: [['water_bucket', 1]],
    target: 'stone',
    pitch: AT_TARGET,
    act: (page) => useTargetedBlock(page),
    done: (seen) => seen.holds(IN_FRONT, 'water') && seen.count('bucket') === 1,
  },
  {
    name: 'get in a boat',
    pitch: AT_TARGET,
    world: { entities: [{ _tag: 'vehicle', entityId: 'boat', vehicleType: 'boat', at: { x: 8.5, y: 200, z: 7 }, occupant: null }] },
    act: (page) => useTargetedBlock(page),
    done: (seen) => seen.entity('boat')?.occupant === PLAYER,
  },
  {
    name: 'pull a lever',
    target: 'lever',
    pitch: AT_TARGET,
    act: (page) => useTargetedBlock(page),
    done: (seen) => seen.leverIsOn(),
  },
  {
    name: 'sleep in a bed',
    target: 'bed',
    pitch: AT_TARGET,
    world: { timeWeather: { timeOfDay: 13_000, weather: 'clear' } },
    act: (page) => useTargetedBlock(page),
    done: (seen) => JSON.stringify(seen.all('SleepEvents')).includes(`"${PLAYER}"`),
  },
  {
    name: 'chat',
    act: async (page) => {
      await page.keyboard.press('KeyT')
      const input = page.getByTestId('input-S19-chat')
      await input.fill('hello')
      await input.press('Enter')
    },
    done: (seen) => seen.all('Chat').some((message) => message['player'] === PLAYER && message['text'] === 'hello'),
  },
]

const serverState = ({ hotbar = [], hunger = 20, pitch = 0, target, world }: Operation): ServerState => ({
  timeWeather: { timeOfDay: 6_000, weather: 'clear' },
  ...world,
  playerPositions: [{ player: PLAYER, at: FEET, facing: { yawRadians: 0, pitchRadians: pitch } }],
  vitals: [{ player: PLAYER, state: { health: 20, hunger, experience: 0 } }],
  inventories: [{
    player: PLAYER,
    state: {
      selectedSlot: 0,
      slots: Array.from({ length: INVENTORY_SLOT_COUNT }, (_, slot) => {
        const stack = hotbar[slot]
        return stack === undefined ? null : { item: stack[0], count: stack[1], components: null }
      }),
    },
  }],
  blocks: [
    ...Array.from({ length: 9 }, (_, x) => Array.from({ length: 13 }, (__, z) => ({ at: { x: x + 4, y: FEET.y - 1, z }, block: 'stone' }))).flat(),
    ...(target === undefined ? [] : [{ at: TARGET, block: target }]),
  ],
})

const enter = async (page: Page, address: string, item: string | undefined): Promise<void> => {
  await page.goto(address)
  await expect(page.locator('#game-canvas')).toHaveAttribute('data-multiplayer-connection', 'connected', { timeout: BOOT_MS })
  await expect(page.locator('[data-mx-ui="loading"]:visible')).toHaveCount(0, { timeout: BOOT_MS })
  await expect.poll(async () => {
    const { inventory } = await callQa<{ readonly inventory: { readonly slots: ReadonlyArray<Stack | null> } }>(page, 'gameplay.snapshot')
    return inventory.slots[0]?.item
  }, { timeout: BOOT_MS }).toBe(item)
}

const play = async (page: Page, role: Role, operation: Operation): Promise<void> => {
  await openSave(page, [])
  const session = page.url()
  await withServer(async ({ url }) => {
    const address = new URL(session)
    address.searchParams.set('multiplayer', url)
    address.searchParams.set('player', PLAYER)
    address.searchParams.set('multiplayerName', PLAYER)
    const item = operation.hotbar?.[0]?.[0]
    const early = role === 'guest' ? await Client.joined(url, 'bob') : undefined
    await enter(page, address.href, item)
    const client = early ?? await Client.joined(url, 'bob')
    try {
      const witness = new Witness(client)
      if (role === 'reconnected') {
        await enter(page, address.href, item)
        await expect.poll(async () => (await witness.look()).all('PlayerLeave').length, 'the server saw the player leave').toBeGreaterThan(0)
      }
      await expect(page.locator('#game-canvas')).toHaveAttribute('data-multiplayer-player-count', '2')
      await expect.poll(async () => (await witness.look()).poses.at(-1)?.at.y, {
        message: 'the player stands on the platform', timeout: BOOT_MS,
      }).toBeCloseTo(FEET.y, 1)

      expect(operation.done(await witness.begin()), 'nothing has happened yet').toBe(false)
      const until = async (): Promise<boolean> => {
        const deadline = Date.now() + SETTLE_MS
        while (Date.now() < deadline) {
          if (operation.done(await witness.look())) return true
          await page.waitForTimeout(100)
        }
        return operation.done(await witness.look())
      }
      await lockOnCanvas(page)
      await operation.act(page, until)
      const happened = await until()
      const rejection = await page.locator('#game-canvas').getAttribute('data-multiplayer-rejection')
      expect(happened, `the other player sees the ${role} ${operation.name}; the last refusal was ${rejection ?? 'none'}`).toBe(true)
    } finally {
      client.close()
    }
  }, serverState(operation))
}

for (const operation of OPERATIONS) {
  for (const role of ROLES) {
    test(`M-04 ${operation.name} as ${role}`, { tag: '@catalog:t2/M-04' }, async ({ page }) => {
      await play(page, role, operation)
    })
  }
}

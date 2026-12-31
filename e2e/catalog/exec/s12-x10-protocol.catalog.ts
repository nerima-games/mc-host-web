// X-10: every client-to-server multiplayer message, sent six ways against a real mc-server.
// No browser and no QA surface: the spec speaks the wire protocol over `ws`.
import { blockIdOf, defaultBlockState, encodeBlockState } from '@nerima-games/mc-kernel'
import { expect } from '@playwright/test'
import { Option, Result } from 'effect'
import { tsImport } from 'tsx/esm/api'

import { test } from '../cases/measured'
import { SERVER_STATES } from './s12-server-states'
import { Client, join_, onStage, positionOf, resume, stable, WORLD, wire, type Message, type Point, type ServerState, type Stage, type World } from './s12-wire'

const shared = await tsImport('@nerima-games/mc-server/shared', import.meta.url) as typeof import('@nerima-games/mc-server/shared')

const VARIANTS = ['normal', 'invalid', 'duplicate', 'reordered', 'delayed', 'spoofed'] as const
type Variant = (typeof VARIANTS)[number]
type Scenarios = Record<Variant, (stage: Stage) => Promise<void>>

const declare = (tag: string, scenarios: Scenarios, unverified?: string, state?: ServerState, world: World = WORLD): void => {
  test(`X-10 ${tag}`, { tag: '@catalog:t3/X-10' }, async () => {
    test.info().annotations.push({ type: 'qa-state-changes', description: '0' })
    for (const variant of VARIANTS) {
      await test.step(variant, () => onStage(scenarios[variant], state, undefined, world))
    }
    test.skip(unverified !== undefined && test.info().errors.length === 0, unverified ?? '')
  })
}

// ---------------------------------------------------------------------------
// Commands that carry an id and the revision they were decided against
// ---------------------------------------------------------------------------

type Header = { readonly id: string; readonly revision: number; readonly player: string; readonly spawn: Point }

const replyId = (message: Message): unknown =>
  message['commandId'] ?? message['requestId'] ?? (message['result'] as Record<string, unknown> | undefined)?.['requestId']

const isAccepted = (message: Message): boolean =>
  message._tag.endsWith('Accepted')
  || message['accepted'] === true
  || (message['result'] as Record<string, unknown> | undefined)?.['accepted'] === true

const reasonOf = (message: Message): unknown =>
  message['reason'] ?? (message['result'] as Record<string, unknown> | undefined)?.['reason']

// `toEqual` overlooks an undefined at the end of a list, so an answer without a reason is named.
const reasonsOf = (messages: readonly Message[]): unknown[] =>
  messages.map((message) => isAccepted(message) ? 'accepted' : reasonOf(message) ?? `${message._tag} without a reason`)

const repliesTo = (messages: readonly Message[], id: string): Message[] => messages.filter((message) => replyId(message) === id)

/** Replaces every `expectedRevision` in the frame with a value no schema admits. */
const corrupt = (frame: string): string => {
  let changed = 0
  const text = JSON.stringify(JSON.parse(frame), (key, value: unknown) => {
    if (key !== 'expectedRevision') return value
    changed += 1
    return 'not-a-revision'
  })
  if (changed === 0) throw new Error(`frame has no expectedRevision: ${frame}`)
  return text
}

type CommandKind = {
  readonly tag: string
  readonly frame: (header: Header) => string
  /** The revision the server compares `expectedRevision` with. */
  readonly revisionOf?: (client: Client) => Promise<number>
  /** Moves that revision forward through another player. */
  readonly advance?: (stage: Stage) => Promise<void>
  /** The world the command is accepted in. A fresh one when absent. */
  readonly state?: ServerState
  /** Runs before every variant's own frames. */
  readonly prepare?: (stage: Stage) => Promise<void>
  /** The one answer the server has for this command, in any world. Absent when it can accept it. */
  readonly refusal?: string
  /** Counts what one application leaves behind, for a command after which the revision moves by itself. */
  readonly applications?: (snapshot: Message) => number
  readonly verifyEffect?: (messages: readonly Message[]) => void
  /** What a second copy is answered with, when it is not the first result again. */
  readonly duplicateReason?: string
  /** The server drops a command naming another actor without any reply. */
  readonly silentOnSpoof?: boolean
  /** The realm an accepted command moves the player to. The server announces the arrival there once, beside its answer. */
  readonly movesTo?: 'end' | 'nether'
  /** Variants the server cannot be made to answer; the case then reads not-run. */
  readonly unverified?: string
}

const advanceWorld = async ({ bob }: Stage): Promise<void> => {
  const before = await bob.revision()
  bob.send(wire({
    _tag: 'PlayerInventoryCommand', commandId: 'advance', expectedRevision: before, player: 'bob', world: WORLD,
    action: { _tag: 'select-slot', slot: 2 },
  }))
  await bob.barrier()
  expect(await bob.revision(), 'another player moved the world revision').toBeGreaterThan(before)
}

const declareCommand = ({ tag, frame, revisionOf = (client) => client.revision(), advance = advanceWorld, refusal, duplicateReason, silentOnSpoof = false, movesTo, unverified, state, prepare = async () => {}, applications, verifyEffect }: CommandKind): void => {
  const outcome = refusal ?? 'accepted'
  const stale = unverified === undefined ? 'stale-revision' : outcome
  /** The answers to one command, once the messages hold exactly the arrivals that the accepted commands announce. */
  const answersTo = (messages: readonly Message[], id: string, accepted: ReadonlyArray<string> = []): Message[] => {
    const announced = messages.filter(({ _tag }) => _tag === 'RealmTransferSnapshot')
    expect.soft(
      announced.map((message) => [message['commandId'], message['destinationWorld']]),
      `${tag}: arrivals announced`,
    ).toStrictEqual(movesTo === undefined ? [] : accepted.map((commandId) => [commandId, movesTo]))
    return repliesTo(messages, id).filter((message) => !announced.includes(message))
  }
  declare(tag, {
    normal: async (stage) => {
      await prepare(stage)
      const revision = await revisionOf(stage.alice)
      stage.alice.send(frame({ id: 'c1', revision, player: 'alice', spawn: stage.alice.spawn }))
      const messages = await stage.alice.barrier()
      const replies = answersTo(messages, 'c1', ['c1'])
      verifyEffect?.(messages)
      expect.soft(stage.alice.closeCode, `${tag}: a well-formed frame keeps the connection`).toBeUndefined()
      if (unverified === undefined || refusal !== undefined) expect.soft(reasonsOf(replies), `${tag}: one result, ${outcome}`).toEqual([outcome])
    },
    invalid: async (stage) => {
      await prepare(stage)
      const before = await stage.bob.authoritative()
      stage.alice.send(corrupt(frame({ id: 'c1', revision: Number(before['revision']), player: 'alice', spawn: stage.alice.spawn })))
      await stage.alice.until(() => false)
      expect.soft(stage.alice.closeCode, `${tag}: a malformed frame closes the connection`).toBe(1008)
      expect.soft(stable(await stage.bob.authoritative()), `${tag}: a malformed command changes nothing`).toEqual(stable(before))
    },
    duplicate: async (stage) => {
      await prepare(stage)
      const revision = await revisionOf(stage.alice)
      const world = await stage.bob.revision()
      const once = frame({ id: 'c1', revision, player: 'alice', spawn: stage.alice.spawn })
      stage.alice.send(once)
      stage.alice.send(once)
      const messages = await stage.alice.barrier()
      const replies = answersTo(messages, 'c1', ['c1'])
      verifyEffect?.(messages)
      if (unverified === undefined || refusal !== undefined) {
        expect.soft(reasonsOf(replies), `${tag}: one answer per copy`).toEqual([outcome, duplicateReason ?? outcome])
        if (duplicateReason === undefined) {
          expect.soft(new Set(replies.map((reply) => JSON.stringify(reply))).size, `${tag}: one distinct result`).toBe(1)
        }
      }
      if (applications === undefined) expect.soft(await stage.bob.revision(), `${tag}: applied at most once`).toBeLessThanOrEqual(world + 1)
      else expect.soft(applications(await stage.bob.authoritative()), `${tag}: applied once`).toBe(1)
    },
    reordered: async (stage) => {
      await prepare(stage)
      const revision = await revisionOf(stage.alice)
      stage.alice.send(frame({ id: 'later', revision: revision + 1, player: 'alice', spawn: stage.alice.spawn }))
      stage.alice.send(frame({ id: 'earlier', revision, player: 'alice', spawn: stage.alice.spawn }))
      const late = answersTo(await stage.alice.barrier(), 'later', ['earlier'])
      if (unverified === undefined || refusal !== undefined) {
        expect.soft(reasonsOf(late), `${tag}: a command from the future is stale`).toEqual(['stale-revision'])
      }
      expect.soft(stage.alice.closeCode, `${tag}: overtaking keeps the connection`).toBeUndefined()
    },
    delayed: async (stage) => {
      await prepare(stage)
      const revision = await revisionOf(stage.alice)
      await advance(stage)
      await stage.alice.barrier()
      const before = await stage.bob.authoritative()
      stage.alice.send(frame({ id: 'c1', revision, player: 'alice', spawn: stage.alice.spawn }))
      const replies = answersTo(await stage.alice.barrier(), 'c1')
      if (unverified === undefined || refusal !== undefined) expect.soft(reasonsOf(replies), `${tag}: a stale command is refused`).toEqual([stale])
      expect.soft(stable(await stage.bob.authoritative()), `${tag}: a stale command changes nothing`).toEqual(stable(before))
    },
    spoofed: async (stage) => {
      await prepare(stage)
      const revision = await revisionOf(stage.alice)
      const before = await stage.alice.authoritative()
      stage.bob.send(frame({ id: 'c1', revision, player: 'alice', spawn: stage.alice.spawn }))
      const replies = stage.bob.closeCode === undefined ? answersTo(await stage.bob.barrier(), 'c1') : []
      if (unverified === undefined || refusal !== undefined) {
        expect.soft(reasonsOf(replies), `${tag}: another client cannot act as alice`).toEqual(silentOnSpoof ? [] : ['unauthorized-player'])
      }
      expect.soft(stable(await stage.alice.authoritative()), `${tag}: alice is unchanged`).toEqual(stable(before))
    },
  }, unverified, state)
}

const NEAR = { x: 2, y: 200, z: 0 } as const
type Payload = Record<string, unknown> | ((header: Header) => Record<string, unknown>)
type KindOptions = Pick<CommandKind, 'refusal' | 'duplicateReason' | 'applications' | 'movesTo' | 'verifyEffect'>
const payloadOf = (payload: Payload, header: Header): Record<string, unknown> => typeof payload === 'function' ? payload(header) : payload
const entitiesOf = (snapshot: Message, tag: string): number =>
  (snapshot['entities'] as ReadonlyArray<Message> | undefined ?? []).filter((entity) => entity._tag === tag).length
const heldBy = (snapshot: Message, player: string): number =>
  (snapshot['inventories'] as ReadonlyArray<{ player: string; state: { slots: ReadonlyArray<{ count: number } | null> } }>)
    .find((entry) => entry.player === player)?.state.slots[0]?.count ?? 0

const authoritativeCommands: ReadonlyArray<readonly [string, Payload, KindOptions?]> = [
  ['PlayerInventoryCommand', { action: { _tag: 'select-slot', slot: 1 } }],
  ['PlayerVitalsCommand', { action: { _tag: 'activity', activity: 'walk', amount: 1 } }],
  // The server owns the clock and the weather; no client may set them.
  ['WorldTimeWeatherCommand', { action: { _tag: 'set-time', timeOfDay: 6_000 } }, { refusal: 'invalid-command' }],
  ['ContainerCommand', { action: { _tag: 'open' }, containerId: 'overworld:2,200,0' }],
  ['FurnaceCommand', {
    action: { _tag: 'move-item', count: 1, source: { _tag: 'player-slot', slot: 0 }, destination: { _tag: 'furnace-slot', slot: 'input' } },
    furnaceId: '["overworld",2,200,0]',
  }],
  ['VillagerTradeCommand', { action: 'execute-trade', offerId: 'offer', villagerId: 'villager' }],
  ['EntityAttackCommand', { entityId: 'target', heldSlot: 0 }],
  ['EntityPickupCommand', { entityId: 'drop' }],
  ['BowUseCommand', { action: 'start' }],
  ['IgniteTntCommand', { at: NEAR }, { applications: (snapshot) => entitiesOf(snapshot, 'primed-tnt') }],
  // Its first copy moves the player to another realm, where this server no longer speaks for them.
  ['EndPortalUseCommand', { portal: NEAR }, { duplicateReason: 'unauthorized-player', movesTo: 'end' }],
  ['ThrowEyeOfEnderCommand', {}, { applications: (snapshot) => 2 - heldBy(snapshot, 'alice') }],
  ['InsertEyeIntoEndPortalFrameCommand', ({ spawn }) => ({ frame: { x: Math.floor(spawn.x), y: Math.floor(spawn.y) - 1, z: Math.floor(spawn.z) } })],
  ['NetherPortalUseCommand', ({ spawn }) => ({ portal: { x: -1, y: Math.floor(spawn.y), z: 0 } }), { duplicateReason: 'unauthorized-player', movesTo: 'nether' }],
  ['ToggleLeverCommand', { lever: NEAR }],
  ['EnderPearlCommand', {}],
  ['BucketUseCommand', {}],
  ['VehicleUseCommand', {}],
  ['FishingCommand', { action: 'cast' }],
  ['VehicleCommand', { action: 'mount', entityId: 'boat' }],
  ['BrewingCommand', { action: { _tag: 'insert-bottle', slot: 0, bottleIndex: 0 }, at: NEAR }],
  ['DrinkPotionCommand', { slot: 0 }],
]

const stateFor = (tag: string): Pick<CommandKind, 'state'> => {
  const state = SERVER_STATES[tag]
  return state === undefined ? {} : { state }
}

for (const [tag, payload, options = {}] of authoritativeCommands) {
  declareCommand({
    tag,
    ...options,
    ...stateFor(tag),
    frame: (header) => wire({
      _tag: tag, commandId: header.id, expectedRevision: header.revision, player: header.player, world: WORLD, ...payloadOf(payload, header),
    }),
  })
}

type Encoder = (command: never) => string
const worldCommands: ReadonlyArray<readonly [string, Encoder, Record<string, unknown>, KindOptions?]> = [
  ['CraftingCommand', shared.encodeCraftingCommand as Encoder, { grid: { width: 2, height: 2, cells: ['oak_log', null, null, null] } }],
  ['AnvilCommand', shared.encodeAnvilCommand as Encoder, { slot: 0, name: 'probe' }, { verifyEffect: (messages) => {
    expect(messages.filter((message) => message._tag === 'PlayerAnvilNamesDelta')).toEqual([
      expect.objectContaining({ names: [expect.objectContaining({ slot: 0, name: 'probe' })] }),
    ])
  } }],
  ['EnchantingCommand', shared.encodeEnchantingCommand as Encoder, { slot: 0, offer: 0, at: NEAR, bookshelfCount: 0 }, { verifyEffect: (messages) => {
    expect(messages.filter((message) => message._tag === 'PlayerEnchantmentsDelta')).toEqual([
      expect.objectContaining({ items: [expect.objectContaining({ slot: 0, item: expect.objectContaining({ item: 'iron_boots', enchantments: expect.arrayContaining([expect.anything()]) }) })] }),
    ])
  } }],
  ['PlayerDamageCommand', shared.encodePlayerDamageCommand as Encoder, { amount: 1 }],
]

for (const [tag, encode, payload, options = {}] of worldCommands) {
  declareCommand({
    tag,
    ...options,
    ...stateFor(tag),
    frame: ({ id, revision, player }) =>
      encode({ _tag: tag, commandId: id, expectedRevision: revision, player, world: WORLD, ...payload } as never),
  })
}

const damageWither = ({ id, revision, player }: Pick<Header, 'id' | 'revision' | 'player'>): string => JSON.stringify({
  _tag: 'WitherCommand',
  command: { _tag: 'DamageWither', actor: player, requestId: id, expectedRevision: revision, id: 'wither-1', amount: 1, kind: 'melee' },
})
/** Withers have a revision of their own; it starts at 0 with the server. */
const advanceWither = async ({ bob }: Stage): Promise<void> => {
  bob.send(damageWither({ id: 'advance', revision: 0, player: 'bob' }))
  expect(reasonsOf(repliesTo(await bob.barrier(), 'advance')), 'another player moved the wither revision').toEqual(['accepted'])
}

declareCommand({
  tag: 'SummonWither',
  ...stateFor('SummonWither'),
  revisionOf: async () => 0,
  advance: advanceWither,
  silentOnSpoof: true,
  frame: ({ id, revision, player }) => JSON.stringify({
    _tag: 'WitherCommand',
    command: { _tag: 'SummonWither', actor: player, requestId: id, expectedRevision: revision, dimension: WORLD, position: NEAR },
  }),
})
declareCommand({
  tag: 'DamageWither',
  ...stateFor('DamageWither'),
  revisionOf: async () => 0,
  advance: advanceWither,
  silentOnSpoof: true,
  frame: damageWither,
})
const damageDragon = ({ id, revision, player }: Pick<Header, 'id' | 'revision' | 'player'>): string => JSON.stringify({
  _tag: 'EnderDragonCommand',
  command: { _tag: 'DamageEnderDragon', actor: player, requestId: id, expectedRevision: revision },
})
const dragonState: ServerState = {
  playerPositions: ['alice', 'bob'].map((player) => ({ player, at: { x: 0, y: 72, z: 0 }, facing: { yawRadians: 0, pitchRadians: 0 } })),
  enderDragon: { phase: 'perching', phaseTimerSecs: 0, health: 200, rewardEmitted: false },
}
const dragonReading = async (client: Client): Promise<{ revision: number; health: number }> => {
  const message = await client.dragon()
  const revision = message['revision']
  const snapshot = message['snapshot'] as { health?: unknown } | undefined
  if (typeof revision !== 'number' || typeof snapshot?.health !== 'number') throw new Error('invalid dragon snapshot')
  return { revision, health: snapshot.health }
}
let dragonDamage: number | undefined
declare('DamageEnderDragon', {
  normal: async ({ alice }) => {
    const before = await dragonReading(alice)
    alice.send(damageDragon({ id: 'c1', revision: before.revision, player: 'alice' }))
    expect(reasonsOf(repliesTo(await alice.barrier(), 'c1'))).toEqual(['accepted'])
    const after = await dragonReading(alice)
    dragonDamage = before.health - after.health
    expect(dragonDamage).toBeGreaterThan(0)
  },
  invalid: async ({ alice, bob }) => {
    const before = await dragonReading(bob)
    alice.send(corrupt(damageDragon({ id: 'c1', revision: before.revision, player: 'alice' })))
    await alice.until(() => false)
    expect(alice.closeCode).toBe(1008)
    expect((await dragonReading(bob)).health).toBe(before.health)
  },
  duplicate: async ({ alice }) => {
    const before = await dragonReading(alice)
    const frame = damageDragon({ id: 'c1', revision: before.revision, player: 'alice' })
    alice.send(frame)
    alice.send(frame)
    const replies = repliesTo(await alice.barrier(), 'c1')
    expect(reasonsOf(replies)).toEqual(['accepted', 'accepted'])
    expect(new Set(replies.map((reply) => JSON.stringify(reply))).size).toBe(1)
    expect(before.health - (await dragonReading(alice)).health).toBe(dragonDamage)
  },
  reordered: async ({ alice }) => {
    const before = await dragonReading(alice)
    alice.send(damageDragon({ id: 'later', revision: Number.MAX_SAFE_INTEGER, player: 'alice' }))
    alice.send(damageDragon({ id: 'earlier', revision: before.revision, player: 'alice' }))
    const replies = await alice.barrier()
    expect(reasonsOf(repliesTo(replies, 'later'))).toEqual(['stale-revision'])
    expect(reasonsOf(repliesTo(replies, 'earlier'))).toEqual(['accepted'])
  },
  delayed: async ({ alice, bob }) => {
    const before = await dragonReading(alice)
    bob.send(damageDragon({ id: 'advance', revision: before.revision, player: 'bob' }))
    expect(reasonsOf(repliesTo(await bob.barrier(), 'advance'))).toEqual(['accepted'])
    const advanced = await dragonReading(bob)
    alice.send(damageDragon({ id: 'c1', revision: before.revision, player: 'alice' }))
    expect(reasonsOf(repliesTo(await alice.barrier(), 'c1'))).toEqual(['stale-revision'])
    expect((await dragonReading(bob)).health).toBe(advanced.health)
  },
  spoofed: async ({ alice, bob }) => {
    const before = await dragonReading(alice)
    bob.send(damageDragon({ id: 'c1', revision: before.revision, player: 'alice' }))
    expect(repliesTo(await bob.barrier(), 'c1')).toEqual([])
    expect((await dragonReading(alice)).health).toBe(before.health)
  },
}, undefined, dragonState, 'end')

// Sleep has its own revision, sent to a player on join and moved by a player leaving.
const sleepRevisions = new WeakMap<Client, number>()
const sleepRevision = async (client: Client): Promise<number> => sleepRevisions.get(client) ?? 0
const recordSleep = (client: Client, messages: readonly Message[], label: string): void => {
  const events = messages.filter((message) => message._tag === 'SleepEvents')
  expect(events.length, label).toBeGreaterThan(0)
  sleepRevisions.set(client, Number(events.at(-1)!['revision']))
}
const advanceSleep = async ({ url, alice }: Stage): Promise<void> => {
  const carol = await Client.joined(url, 'carol')
  carol.send(wire({ _tag: 'PlayerLeave', player: 'carol' }))
  await carol.until(() => false)
  recordSleep(alice, await alice.barrier(), 'a leaving player moved the sleep revision')
}
const sleepFrame = (tag: string) => ({ id, revision, player }: Pick<Header, 'id' | 'revision' | 'player'>): string => JSON.stringify({
  _tag: 'SleepCommand',
  command: {
    _tag: tag, actor: player, session: player, requestId: id, expectedRevision: revision, clientTick: 1,
    ...(tag === 'EnterSleep' ? { bed: NEAR } : {}),
  },
})
// The server drops a client that spoofs, and skips the night once everybody left is asleep.
const fallAsleepBesideSomeoneAwake = async ({ alice, join }: Stage): Promise<void> => {
  await join('dave')
  alice.send(sleepFrame('EnterSleep')({ id: 'enter', revision: await sleepRevision(alice), player: 'alice' }))
  recordSleep(alice, await alice.barrier(), 'alice falls asleep')
}

for (const tag of ['EnterSleep', 'LeaveSleep']) {
  declareCommand({
    tag,
    ...stateFor(tag),
    ...(tag === 'LeaveSleep' ? { prepare: fallAsleepBesideSomeoneAwake } : {}),
    duplicateReason: 'duplicate-request',
    silentOnSpoof: true,
    revisionOf: sleepRevision,
    advance: advanceSleep,
    frame: sleepFrame(tag),
  })
}

// ---------------------------------------------------------------------------
// Messages without a revision
// ---------------------------------------------------------------------------

const texts = (messages: readonly Message[]): unknown[] =>
  messages.filter((message) => message._tag === 'Chat').map((message) => message['text'])
const chat = (player: string, text: unknown): string => JSON.stringify({ ...JSON.parse(wire({ _tag: 'Chat', player, text: 'x' })), message: { _tag: 'Chat', player, text } })

declare('Chat', {
  normal: async ({ alice, bob }) => {
    alice.send(chat('alice', 'hello'))
    await alice.barrier()
    expect.soft(texts(await bob.barrier())).toEqual(['hello'])
  },
  invalid: async ({ alice, bob }) => {
    alice.send(chat('alice', 5))
    await alice.until(() => false)
    expect.soft(alice.closeCode, 'a malformed frame closes the connection').toBe(1008)
    expect.soft(texts(await bob.barrier())).toEqual([])
  },
  duplicate: async ({ alice, bob }) => {
    alice.send(chat('alice', 'twice'))
    alice.send(chat('alice', 'twice'))
    await alice.barrier()
    expect.soft(texts(await bob.barrier())).toEqual(['twice', 'twice'])
  },
  reordered: async ({ alice, bob }) => {
    alice.send(chat('alice', 'second'))
    alice.send(chat('alice', 'first'))
    await alice.barrier()
    expect.soft(texts(await bob.barrier()), 'relayed in arrival order').toEqual(['second', 'first'])
  },
  delayed: async (stage) => {
    await advanceWorld(stage)
    stage.alice.send(chat('alice', 'late'))
    await stage.alice.barrier()
    expect.soft(texts(await stage.bob.barrier())).toEqual(['late'])
  },
  spoofed: async ({ alice, bob }) => {
    bob.send(chat('alice', 'forged'))
    await bob.until(() => false)
    expect.soft(bob.closeCode, 'speaking as another player closes the connection').toBe(1008)
    expect.soft(texts(await alice.barrier())).toEqual([])
  },
})

const move = (player: string, from: Point, offset: number | string): string => {
  const frame = JSON.parse(wire({ _tag: 'PlayerMove', player, world: WORLD, at: from, facing: { yawRadians: 0, pitchRadians: 0 } })) as { message: { at: { x: unknown } } }
  frame.message.at.x = typeof offset === 'number' ? from.x + offset : offset
  return JSON.stringify(frame)
}
let observers = 0
const worldSnapshotOf = async (url: string): Promise<Message> => {
  observers += 1
  const id = `observer-${String(observers)}`
  const observer = await Client.open(url)
  try {
    observer.send(resume(id))
    await observer.until((message) => message._tag === 'PlayerResumeAccepted')
    observer.send(join_(id))
    const snapshot = (await observer.barrier()).find((message) => message._tag === 'WorldSnapshot')
    if (snapshot === undefined) throw new Error('join returned no WorldSnapshot')
    return snapshot
  } finally {
    observer.close()
  }
}
const movesOf = (messages: readonly Message[], player: string): unknown[] => messages
  .filter((message) => message._tag === 'PlayerMove' && message['player'] === player)
  .map((message) => (message['at'] as Point).x)
const xOf = async (url: string): Promise<number | undefined> => positionOf(await worldSnapshotOf(url), 'alice')?.x

declare('PlayerMove', {
  normal: async ({ alice, bob }) => {
    alice.send(move('alice', alice.spawn, 0.2))
    await alice.barrier()
    expect.soft(movesOf(await bob.barrier(), 'alice')).toContain(alice.spawn.x + 0.2)
  },
  invalid: async ({ url, alice }) => {
    alice.send(move('alice', alice.spawn, 'far'))
    await alice.until(() => false)
    expect.soft(alice.closeCode).toBe(1008)
    // A disconnected player leaves the snapshot, so it is read back by resuming.
    expect.soft(positionOf(await worldSnapshotOf(url), 'alice') ?? alice.spawn, 'the position did not change').toEqual(alice.spawn)
  },
  duplicate: async ({ url, alice }) => {
    alice.send(move('alice', alice.spawn, 0.2))
    alice.send(move('alice', alice.spawn, 0.2))
    await alice.barrier()
    expect.soft(await xOf(url)).toBe(alice.spawn.x + 0.2)
  },
  reordered: async ({ url, alice }) => {
    alice.send(move('alice', alice.spawn, 0.4))
    alice.send(move('alice', alice.spawn, 0.2))
    await alice.barrier()
    expect.soft(await xOf(url), 'the last arrival wins').toBe(alice.spawn.x + 0.2)
  },
  delayed: async (stage) => {
    await advanceWorld(stage)
    stage.alice.send(move('alice', stage.alice.spawn, 0.2))
    await stage.alice.barrier()
    expect.soft(await xOf(stage.url)).toBe(stage.alice.spawn.x + 0.2)
  },
  spoofed: async ({ url, alice, bob }) => {
    bob.send(move('alice', alice.spawn, 0.4))
    await bob.until(() => false)
    expect.soft(bob.closeCode).toBe(1008)
    expect.soft(await xOf(url)).toBe(alice.spawn.x)
  },
})

const stateOf = (block: string): number => {
  const id = Option.getOrThrow(blockIdOf(block as never))
  return Result.getOrThrow(Result.flatMap(defaultBlockState(id), (values) => encodeBlockState(id, values)))
}
const place = (player: string, at: Point, item: string): string => wire({ _tag: 'BlockPlace', player, at, block: item, state: stateOf(item) })
const breakBlock = (player: string, at: Point): string => wire({ _tag: 'BlockBreak', player, at })
const rejections = (messages: readonly Message[]): unknown[] =>
  messages.filter((message) => message._tag === 'BlockMutationRejected').map((message) => message['reason'])
const corruptCell = (frame: string): string => {
  const parsed = JSON.parse(frame) as { message: { at: { x: unknown } } }
  parsed.message.at.x = 1.5
  return JSON.stringify(parsed)
}
/** The ground block under the spawn point, or `east` blocks away from it. */
const groundAt = (client: Client, east = 0): Point =>
  ({ x: Math.floor(client.spawn.x) + east, y: Math.floor(client.spawn.y) - 1, z: Math.floor(client.spawn.z) })

/**
 * Breaks ground blocks around the spawn point until one drops an item, and picks
 * it up. That is how a new player gets a block to place; many ground blocks drop
 * nothing by hand, and some neighbouring cells are air.
 */
const obtain = async (client: Client, player: string): Promise<{ cell: Point; item: string }> => {
  // Another player's drops are still queued on this connection.
  await client.barrier()
  for (const down of [0, 1]) {
    for (const [east, south] of [[0, 0], [0, -1], [-1, 0], [1, 0], [0, 1], [-1, -1], [1, -1], [-1, 1], [1, 1], [0, -2]] as const) {
      const ground = groundAt(client, east)
      const cell = { x: ground.x, y: ground.y - down, z: ground.z + south }
      client.send(breakBlock(player, cell))
      const drop = (await client.barrier()).find((message) => message._tag === 'EntitySpawnDelta')?.['entity'] as
        { entityId: string; stack: { item: string } } | undefined
      if (drop === undefined) continue
      const revision = await client.revision()
      const id = `pickup-${player}-${String(cell.x)}-${String(cell.y)}-${String(cell.z)}`
      client.send(wire({ _tag: 'EntityPickupCommand', commandId: id, expectedRevision: revision, player, world: WORLD, entityId: drop.entityId }))
      expect(repliesTo(await client.barrier(), id).filter(isAccepted), `${player} picks the drop up`).toHaveLength(1)
      return { cell, item: drop.stack.item }
    }
  }
  throw new Error('no block around the spawn point dropped an item')
}

declare('BlockPlace', {
  normal: async ({ alice, bob }) => {
    const { cell, item } = await obtain(alice, 'alice')
    await bob.barrier()
    alice.send(place('alice', cell, item))
    expect.soft(rejections(await alice.barrier())).toEqual([])
    expect.soft((await bob.barrier()).map((message) => message._tag)).toContain('ReplicatedWorldDelta')
  },
  invalid: async ({ alice, bob }) => {
    const { cell, item } = await obtain(alice, 'alice')
    const before = await bob.revision()
    alice.send(corruptCell(place('alice', cell, item)))
    await alice.until(() => false)
    expect.soft(alice.closeCode).toBe(1008)
    expect.soft(await bob.revision(), 'the world did not change').toBe(before)
  },
  duplicate: async ({ alice }) => {
    const { cell, item } = await obtain(alice, 'alice')
    alice.send(place('alice', cell, item))
    alice.send(place('alice', cell, item))
    expect.soft(rejections(await alice.barrier()), 'the second copy is refused').toHaveLength(1)
  },
  // The break that would have to follow the placement arrives first.
  reordered: async ({ alice }) => {
    const { cell, item } = await obtain(alice, 'alice')
    alice.send(breakBlock('alice', cell))
    alice.send(place('alice', cell, item))
    expect.soft(rejections(await alice.barrier()), 'only the premature break is refused').toEqual(['missing-block'])
  },
  // Another player fills the cell first.
  delayed: async ({ alice, bob }) => {
    const { cell, item } = await obtain(alice, 'alice')
    const other = await obtain(bob, 'bob')
    await alice.barrier()
    bob.send(place('bob', cell, other.item))
    expect.soft(rejections(await bob.barrier())).toEqual([])
    await alice.barrier()
    alice.send(place('alice', cell, item))
    expect.soft(rejections(await alice.barrier()), 'the late one is refused').toEqual(['occupied'])
  },
  spoofed: async ({ alice, bob }) => {
    const { cell, item } = await obtain(alice, 'alice')
    const before = await alice.revision()
    bob.send(place('alice', cell, item))
    await bob.until(() => false)
    expect.soft(bob.closeCode).toBe(1008)
    expect.soft(await alice.revision(), 'the world did not change').toBe(before)
  },
})

declare('BlockBreak', {
  normal: async ({ alice, bob }) => {
    alice.send(breakBlock('alice', groundAt(alice)))
    expect.soft(rejections(await alice.barrier())).toEqual([])
    expect.soft((await bob.barrier()).map((message) => message._tag)).toContain('ReplicatedWorldDelta')
  },
  invalid: async ({ alice, bob }) => {
    const before = await bob.revision()
    alice.send(corruptCell(breakBlock('alice', groundAt(alice))))
    await alice.until(() => false)
    expect.soft(alice.closeCode).toBe(1008)
    expect.soft(await bob.revision(), 'the world did not change').toBe(before)
  },
  duplicate: async ({ alice }) => {
    alice.send(breakBlock('alice', groundAt(alice)))
    alice.send(breakBlock('alice', groundAt(alice)))
    expect.soft(rejections(await alice.barrier()), 'the second copy is refused').toEqual(['missing-block'])
  },
  // A break of the empty cell overhead overtakes the real one.
  reordered: async ({ alice }) => {
    const ground = groundAt(alice)
    alice.send(breakBlock('alice', { ...ground, y: ground.y + 3 }))
    alice.send(breakBlock('alice', ground))
    expect.soft(rejections(await alice.barrier())).toEqual(['missing-block'])
  },
  delayed: async ({ alice, bob }) => {
    bob.send(breakBlock('bob', groundAt(alice)))
    expect.soft(rejections(await bob.barrier())).toEqual([])
    await alice.barrier()
    alice.send(breakBlock('alice', groundAt(alice)))
    expect.soft(rejections(await alice.barrier()), 'the late one is refused').toEqual(['missing-block'])
  },
  spoofed: async ({ alice, bob }) => {
    const before = await alice.revision()
    bob.send(breakBlock('alice', groundAt(alice)))
    await bob.until(() => false)
    expect.soft(bob.closeCode).toBe(1008)
    expect.soft(await alice.revision(), 'the world did not change').toBe(before)
  },
})

const ping = (nonce: unknown): string => JSON.stringify({ ...JSON.parse(wire({ _tag: 'Ping', nonce: 0 })), message: { _tag: 'Ping', nonce } })
const nonces = (messages: readonly Message[]): unknown[] => messages.filter((message) => message._tag === 'Pong').map((message) => message['nonce'])
const pings = (sent: readonly number[]) => async (stage: Stage): Promise<void> => {
  for (const nonce of sent) stage.alice.send(ping(nonce))
  expect.soft(nonces(await stage.alice.barrier())).toEqual(sent)
}

declare('Ping', {
  normal: pings([-1]),
  invalid: async ({ alice }) => {
    alice.send(ping(1.5))
    await alice.until(() => false)
    expect.soft(alice.closeCode).toBe(1008)
  },
  duplicate: pings([-1, -1]),
  reordered: pings([-1, -2]),
  delayed: async (stage) => {
    await advanceWorld(stage)
    await pings([-1])(stage)
  },
  spoofed: async ({ alice, bob }) => {
    bob.send(ping(-7))
    await bob.barrier()
    expect.soft(nonces(await alice.barrier()), 'a Pong goes to the asker only').toEqual([])
  },
})

const resync = (extra: object = {}): string => JSON.stringify({ ...JSON.parse(wire({ _tag: 'AuthoritativeResyncRequest', world: WORLD })), message: { _tag: 'AuthoritativeResyncRequest', world: WORLD, ...extra } })
const snapshots = (messages: readonly Message[]): Message[] => messages.filter((message) => message._tag === 'AuthoritativeSnapshot')
const resyncs = (frames: readonly object[], expected: number) => async ({ alice }: Stage): Promise<void> => {
  for (const extra of frames) alice.send(resync(extra))
  expect.soft(snapshots(await alice.barrier())).toHaveLength(expected)
}

declare('AuthoritativeResyncRequest', {
  normal: resyncs([{}], 1),
  invalid: async ({ alice }) => {
    alice.send(resync({ lastKnownRevision: -1 }))
    await alice.until(() => false)
    expect.soft(alice.closeCode).toBe(1008)
  },
  duplicate: resyncs([{}, {}], 2),
  reordered: resyncs([{ lastKnownRevision: 9 }, { lastKnownRevision: 0 }], 2),
  delayed: async (stage) => {
    const before = await stage.alice.revision()
    await advanceWorld(stage)
    await stage.alice.barrier()
    stage.alice.send(resync({ lastKnownRevision: before }))
    const [snapshot] = snapshots(await stage.alice.barrier())
    expect.soft(Number(snapshot?.['revision']), 'a stale client receives the current revision').toBeGreaterThan(before)
  },
  spoofed: async ({ alice, bob }) => {
    bob.send(resync())
    await bob.barrier()
    expect.soft(snapshots(await alice.barrier()), 'a snapshot goes to the asker only').toEqual([])
  },
})

const leave = (player: string): string => wire({ _tag: 'PlayerLeave', player })
const leaves = (messages: readonly Message[]): unknown[] => messages.filter((message) => message._tag === 'PlayerLeave').map((message) => message['player'])

declare('PlayerLeave', {
  normal: async ({ alice, bob }) => {
    alice.send(leave('alice'))
    await alice.until(() => false)
    expect.soft(alice.closeCode).toBe(1000)
    expect.soft(leaves(await bob.barrier())).toEqual(['alice'])
  },
  invalid: async ({ alice, bob }) => {
    alice.send(leave('alice').replace('"alice"', '5'))
    await alice.until(() => false)
    expect.soft(alice.closeCode).toBe(1008)
    expect.soft(leaves(await bob.barrier())).toEqual(['alice'])
  },
  duplicate: async ({ alice, bob }) => {
    alice.send(leave('alice'))
    alice.send(leave('alice'))
    await alice.until(() => false)
    expect.soft(leaves(await bob.barrier()), 'one departure').toEqual(['alice'])
  },
  reordered: async ({ alice, bob }) => {
    alice.send(leave('alice'))
    alice.send(chat('alice', 'after leaving'))
    await alice.until(() => false)
    expect.soft(texts(await bob.barrier()), 'nothing is relayed after leaving').toEqual([])
  },
  delayed: async (stage) => {
    await advanceWorld(stage)
    stage.alice.send(leave('alice'))
    await stage.alice.until(() => false)
    expect.soft(leaves(await stage.bob.barrier())).toEqual(['alice'])
  },
  spoofed: async ({ alice, bob }) => {
    bob.send(leave('alice'))
    await bob.until(() => false)
    expect.soft(bob.closeCode).toBe(1008)
    await alice.barrier()
    expect.soft(alice.closeCode, 'alice stays connected').toBeUndefined()
  },
})

/** A connection that has authenticated as `player` but not joined. */
const authenticated = async (url: string, player: string): Promise<Client> => {
  const client = await Client.open(url)
  client.send(resume(player))
  await client.until((message) => message._tag === 'PlayerResumeAccepted')
  return client
}
const withClient = async (opening: Promise<Client>, run: (client: Client) => Promise<void>): Promise<void> => {
  const client = await opening
  try {
    await run(client)
  } finally {
    client.close()
  }
}
const refused = async (client: Client, label: string): Promise<void> => {
  await client.until(() => false)
  expect.soft(client.closeCode, label).toBe(1008)
}
const joinedPlayers = (messages: readonly Message[]): unknown[] => messages.filter((message) => message._tag === 'PlayerJoin').map((message) => message['player'])

declare('PlayerResume', {
  normal: ({ url }) => withClient(authenticated(url, 'carol'), async (carol) => {
    expect.soft(carol.closeCode).toBeUndefined()
  }),
  invalid: ({ url }) => withClient(Client.open(url), async (carol) => {
    carol.send(JSON.stringify({ _tag: 'PlayerResume', player: 5 }))
    await refused(carol, 'a malformed resume is refused')
  }),
  duplicate: ({ url }) => withClient(authenticated(url, 'carol'), async (carol) => {
    carol.send(resume('carol'))
    await refused(carol, 'a second resume is not a join')
  }),
  reordered: ({ url }) => withClient(Client.open(url), async (carol) => {
    carol.send(join_('carol'))
    carol.send(resume('carol'))
    await refused(carol, 'join before resume is refused')
  }),
  delayed: (stage) => withClient(Client.open(stage.url), async (carol) => {
    await advanceWorld(stage)
    carol.send(resume('carol'))
    await carol.until((message) => message._tag === 'PlayerResumeAccepted')
    expect.soft(carol.closeCode).toBeUndefined()
  }),
  spoofed: ({ url, alice }) => withClient(Client.open(url), async (intruder) => {
    intruder.send(resume('alice'))
    await refused(intruder, 'a connected id cannot be claimed')
    await alice.barrier()
    expect.soft(alice.closeCode, 'alice stays connected').toBeUndefined()
  }),
})

declare('PlayerJoin', {
  normal: ({ url, bob }) => withClient(Client.joined(url, 'carol'), async () => {
    expect.soft(joinedPlayers(await bob.barrier())).toEqual(['carol'])
  }),
  invalid: ({ url, bob }) => withClient(authenticated(url, 'carol'), async (carol) => {
    carol.send(join_('carol').replace('"x":0', '"x":"far"'))
    await refused(carol, 'a malformed join is refused')
    expect.soft(joinedPlayers(await bob.barrier())).toEqual([])
  }),
  duplicate: ({ url, bob }) => withClient(Client.joined(url, 'carol'), async (carol) => {
    carol.send(join_('carol'))
    await refused(carol, 'a second join is refused')
    expect.soft(joinedPlayers(await bob.barrier()), 'announced once').toEqual(['carol'])
  }),
  reordered: ({ url, bob }) => withClient(authenticated(url, 'carol'), async (carol) => {
    carol.send(chat('carol', 'early'))
    carol.send(join_('carol'))
    await refused(carol, 'a message before the join is refused')
    expect.soft(texts(await bob.barrier())).toEqual([])
  }),
  delayed: (stage) => withClient(authenticated(stage.url, 'carol'), async (carol) => {
    await advanceWorld(stage)
    carol.send(join_('carol'))
    expect.soft((await carol.barrier()).map((message) => message._tag)).toContain('AuthoritativeSnapshot')
  }),
  spoofed: ({ url, bob }) => withClient(authenticated(url, 'carol'), async (carol) => {
    carol.send(join_('dave'))
    await refused(carol, 'joining as someone else is refused')
    expect.soft(joinedPlayers(await bob.barrier())).toEqual([])
  }),
})

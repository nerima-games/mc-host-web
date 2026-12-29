// R-03: client-to-server multiplayer messages changed at random, sent to a real mc-server while
// another player looks on. `R03_SEED` picks the sequence and `R03_FRAMES` how many frames each test sends.
import { expect } from '@playwright/test'

import { test } from '../cases/measured'
import { random } from './random'
import { Client, decodeFrame, onStage, stable, wire, WORLD, type Message } from './s12-wire'

const SEED = Number(process.env['R03_SEED'] ?? 1)
const FRAMES = Number(process.env['R03_FRAMES'] ?? 200)
const SEQUENCES = 10
/** Each refused frame costs a connection, so a sequence needs at most one sender per frame. */
const SENDERS = Array.from({ length: FRAMES }, (_, index) => `mallory-${String(index + 1)}`)

type Json = null | boolean | number | string | ReadonlyArray<Json> | { readonly [key: string]: Json }

const at = { x: 1, y: 64, z: 1 }
const command = (tag: string, player: string, payload: Record<string, unknown>): Record<string, unknown> =>
  ({ _tag: tag, commandId: 'fuzz', expectedRevision: 0, player, world: WORLD, ...payload })

/** One well-formed message of each shape a client sends, before anything is changed. */
const MESSAGES: ReadonlyArray<(player: string) => Record<string, unknown>> = [
  (player) => ({ _tag: 'PlayerMove', player, world: WORLD, at, facing: { yawRadians: 0, pitchRadians: 0 } }),
  (player) => ({ _tag: 'BlockBreak', player, at }),
  (player) => ({ _tag: 'BlockPlace', player, at, block: 'stone', state: 0 }),
  (player) => ({ _tag: 'Chat', player, text: 'hello' }),
  () => ({ _tag: 'Ping', nonce: 1 }),
  () => ({ _tag: 'AuthoritativeResyncRequest', world: WORLD }),
  (player) => command('PlayerInventoryCommand', player, { action: { _tag: 'select-slot', slot: 1 } }),
  (player) => command('PlayerVitalsCommand', player, { action: { _tag: 'activity', activity: 'walk', amount: 1 } }),
  (player) => command('WorldTimeWeatherCommand', player, { action: { _tag: 'set-time', timeOfDay: 6_000 } }),
  (player) => command('ContainerCommand', player, { action: { _tag: 'open' }, containerId: 'overworld:1,64,1' }),
  (player) => command('VillagerTradeCommand', player, { action: 'execute-trade', offerId: 'offer', villagerId: 'villager' }),
  (player) => command('EntityAttackCommand', player, { entityId: 'target', heldSlot: 0 }),
  (player) => command('EntityPickupCommand', player, { entityId: 'drop' }),
  (player) => command('BowUseCommand', player, { action: 'start' }),
  (player) => command('IgniteTntCommand', player, { at }),
  (player) => command('ToggleLeverCommand', player, { lever: at }),
  (player) => command('BucketUseCommand', player, {}),
  (player) => command('FishingCommand', player, { action: 'cast' }),
  (player) => command('VehicleCommand', player, { action: 'mount', entityId: 'boat' }),
  (player) => command('BrewingCommand', player, { action: { _tag: 'insert-bottle', slot: 0, bottleIndex: 0 }, at }),
  (player) => command('DrinkPotionCommand', player, { slot: 0 }),
]

const JUNK: ReadonlyArray<Json> = [
  null, true, -1, 0, 1.5, 1e308, -1e308, Number.MAX_SAFE_INTEGER + 1, '', 'x', '__proto__', 'constructor', '\u0000', 'あ'.repeat(5_000), [], [[]], {}, { _tag: 'PlayerJoin' },
]

const isRecord = (value: Json): value is { readonly [key: string]: Json } => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Every place in a message, as the keys that lead to it. */
const pathsOf = (value: Json, path: ReadonlyArray<string> = []): ReadonlyArray<ReadonlyArray<string>> =>
  isRecord(value) ? [path, ...Object.entries(value).flatMap(([key, child]) => pathsOf(child, [...path, key]))] : [path]

const changedAt = (value: Json, path: ReadonlyArray<string>, change: (found: Json) => Json | undefined): Json | undefined => {
  const [key, ...rest] = path
  if (key === undefined || !isRecord(value)) return change(value)
  const child = changedAt(value[key]!, rest, change)
  const { [key]: _, ...others } = value
  return child === undefined ? others : { ...others, [key]: child }
}

/** The text of `frame` with one to three random changes; a few of them leave text that is not JSON. */
const mutated = (frame: string, next: () => number): string => {
  const pick = <A>(from: ReadonlyArray<A>): A => from[Math.floor(next() * from.length)]!
  let value = JSON.parse(frame) as Json
  for (let change = Math.floor(next() * 3); change >= 0; change -= 1) {
    const path = pick(pathsOf(value))
    const kind = next()
    if (kind < 0.6) value = changedAt(value, path, () => pick(JUNK)) ?? null
    else if (kind < 0.8) value = changedAt(value, path, () => undefined) ?? null
    else value = changedAt(value, path, (found) => isRecord(found) ? { ...found, extra: pick(JUNK) } : [found]) ?? null
  }
  const text = JSON.stringify(value)
  const damage = next()
  if (damage < 0.1) return text.slice(0, Math.floor(next() * text.length))
  if (damage < 0.2) {
    const cut = Math.floor(next() * text.length)
    return `${text.slice(0, cut)}${String.fromCharCode(Math.floor(next() * 0xd800))}${text.slice(cut + 1)}`
  }
  return text
}

/** What the world says of alice: her place among the inventories and vitals, whatever the sender did to theirs. */
const stateOf = (snapshot: Message, player: string): unknown => {
  const { inventories, vitals } = stable(snapshot) as Record<'inventories' | 'vitals', ReadonlyArray<{ player: string }>>
  return [inventories, vitals].map((entries) => entries.filter((entry) => entry.player === player))
}

const finite = (value: unknown): boolean => {
  if (typeof value === 'number') return Number.isFinite(value)
  return typeof value !== 'object' || value === null || Object.values(value).every(finite)
}

for (let sequence = 0; sequence < SEQUENCES; sequence += 1) {
  test(`R-03 random messages, sequence ${String(sequence)}`, { tag: '@catalog:t4/R-03' }, async () => {
    const testInfo = test.info()
    const next = random(SEED * 1_000 + sequence)
    let refused = 0
    let stillValid = 0
    await onStage(async ({ url, alice }) => {
      const before = stateOf(await alice.authoritative(), 'alice')
      let sender: Client | undefined
      let senders = 0
      try {
        for (let index = 0; index < FRAMES; index += 1) {
          if (sender === undefined || sender.closeCode !== undefined) {
            senders += 1
            sender = await Client.joined(url, `mallory-${String(senders)}`)
          }
          const make = MESSAGES[Math.floor(next() * MESSAGES.length)]!
          const frame = mutated(wire(make(`mallory-${String(senders)}`)), next)
          const label = `frame ${String(index)}: ${frame.slice(0, 200)}`
          const malformed = decodeFrame(frame)._tag === 'Failure'
          sender.send(frame)
          if (malformed) {
            refused += 1
            await sender.until(() => false).catch(() => [])
            expect.soft(sender.closeCode, `${label} is refused`).toBe(1008)
          } else {
            stillValid += 1
            // A valid frame is answered, ignored or refused; a refusal closes the connection.
            await sender.barrier()
          }
          expect(alice.closeCode, `alice stays connected after ${label}`).toBeUndefined()
        }
      } finally {
        sender?.close()
      }
      const after = await alice.authoritative()
      expect.soft(stateOf(after, 'alice'), 'alice keeps what she had').toEqual(before)
      expect.soft(finite(after), 'no number in the world is broken').toBe(true)
    }, undefined, SENDERS)
    expect(refused, 'the sequence held malformed frames').toBeGreaterThan(0)
    testInfo.annotations.push({ type: 'qa-state-changes', description: '0' })
    await testInfo.attach('r03', { contentType: 'application/json', body: JSON.stringify({ seed: SEED, sequence, frames: FRAMES, refused, stillValid }) })
  })
}

test('R-03 the game client under random server messages', { tag: '@catalog:t4/R-03' }, () => {
  test.skip(true, 'not checked: only the wire state of the other player is judged; no browser client takes part')
})

import { restoreWitherRuntime, snapshotWitherRuntime, summonRuntimeWither } from '@nerima-games/mc-server/shared'
import { BlockAxis, blockIdOf, blockPosition, ChunkAxis, chunkCoord, position, PositionAxis } from '@nerima-games/mc-kernel'
import { EntityId, type NetworkMessage, WorldId } from '@nerima-games/mx-multiplayer'
import { Effect, Option, Result } from 'effect'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { playMobDeaths } from '../apps/web/audio-runtime'
import { makeMultiplayerClientHarness, type MultiplayerClientHarness } from './helpers/multiplayer-client-harness'

const OVERWORLD = WorldId.make('overworld')
const AT = { x: 3, y: 65, z: 4 }

const at = (x: number, y: number, z: number) => position(PositionAxis(x), PositionAxis(y), PositionAxis(z))

const cues = (harness: MultiplayerClientHarness): ReadonlyArray<string> =>
  harness.calls.playedCues.map(({ cueId }) => cueId)

const accept = (harness: MultiplayerClientHarness, sequence: number): void => {
  harness.deliver({
    _tag: 'AuthoritativeCommandAccepted',
    commandId: harness.commandIds.commandIdFor('entity', sequence),
    revision: sequence,
    world: OVERWORLD,
  })
}

const spawn = (harness: MultiplayerClientHarness, entity: object): void => {
  harness.deliver({ _tag: 'EntitySpawnDelta', world: OVERWORLD, revision: 1, entity } as NetworkMessage)
}

const despawn = (harness: MultiplayerClientHarness, entityId: string): void => {
  harness.deliver({ _tag: 'EntityDespawnDelta', world: OVERWORLD, revision: 2, entityId: EntityId.make(entityId) })
}

const zombie = { _tag: 'living', entityId: 'mob:1', entityType: 'zombie', health: 20, maxHealth: 20, at: AT }
const dropped = { _tag: 'item-drop', entityId: 'drop:1', at: AT, stack: { item: 'stone', count: 1 } }

describe('multiplayer effect sounds', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  describe('block break', () => {
    const breakBlock = async (block: 'stone' | 'water' | 'air') => {
      const harness = await makeMultiplayerClientHarness()
      const chunkStore = harness.context.services.currentChunkContext().chunkStore
      Effect.runSync(chunkStore.load(chunkCoord(ChunkAxis(0), ChunkAxis(0))))
      Effect.runSync(chunkStore.setBlock(blockPosition(BlockAxis(AT.x), BlockAxis(AT.y), BlockAxis(AT.z)), Option.getOrThrow(blockIdOf(block))))
      harness.deliver({ _tag: 'BlockBreak', player: harness.localPlayer, world: OVERWORLD, at: AT })
      return harness
    }

    it('plays the broken block at its centre when the server confirms the break', async () => {
      const harness = await breakBlock('stone')

      expect(harness.calls.playedCues).toEqual([{ cueId: 'blockBreak', position: at(3.5, 65.5, 4.5) }])
    })

    it.each(['water', 'air'] as const)('is silent when %s is removed', async (block) => {
      const harness = await breakBlock(block)

      expect(cues(harness)).toEqual([])
    })
  })

  describe('pickup', () => {
    it('plays once when the server accepts the pickup, not when it is asked', async () => {
      const harness = await makeMultiplayerClientHarness()
      harness.client.sendEntityCommand({ _tag: 'EntityPickupCommand', entityId: EntityId.make('drop:1') })
      expect(cues(harness)).toEqual([])

      accept(harness, 1)
      accept(harness, 1)

      expect(cues(harness)).toEqual(['itemPickup'])
    })

    it('is silent for a rejected pickup and for another accepted entity command', async () => {
      const harness = await makeMultiplayerClientHarness()
      harness.client.sendEntityCommand({ _tag: 'EntityPickupCommand', entityId: EntityId.make('drop:1') })
      harness.deliver({
        _tag: 'AuthoritativeCommandRejected',
        commandId: harness.commandIds.commandIdFor('entity', 1),
        world: OVERWORLD,
        revision: 1,
        reason: 'out-of-range',
        resyncRequired: false,
      })
      harness.client.sendEntityCommand({ _tag: 'EntityAttackCommand', entityId: EntityId.make('mob:1'), heldSlot: 0 })
      accept(harness, 2)

      expect(cues(harness)).toEqual([])
    })
  })

  describe('mob death', () => {
    it('plays where a living entity despawns', async () => {
      const harness = await makeMultiplayerClientHarness()
      spawn(harness, zombie)
      despawn(harness, 'mob:1')

      expect(harness.calls.playedCues).toEqual([{ cueId: 'mobDeath', position: at(3, 65, 4) }])
    })

    it('is silent when an item drop or an unknown entity despawns', async () => {
      const harness = await makeMultiplayerClientHarness()
      spawn(harness, dropped)
      despawn(harness, 'drop:1')
      despawn(harness, 'mob:unknown')

      expect(cues(harness)).toEqual([])
    })

    it('plays once per single-player casualty however many stacks and experience it leaves', () => {
      const played: unknown[] = []
      const audio = { play: (cueId: string) => { played.push(cueId) } }

      playMobDeaths(audio, [
        { source: 'a', at: at(0, 0, 0) },
        { source: 'a', at: at(0, 0, 0) },
        { source: 'b', at: at(1, 0, 0) },
      ])
      playMobDeaths(audio, [])

      expect(played).toEqual(['mobDeath', 'mobDeath'])
    })
  })

  describe('wither hits', () => {
    const summoned = Result.getOrThrow(summonRuntimeWither(restoreWitherRuntime(undefined), 'overworld', at(3, 65, 4)))
    const withHealth = (healthPoints: number) => ({
      ...summoned,
      withers: summoned.withers.map((wither) => ({
        ...wither,
        state: { ...wither.state, healthPoints: healthPoints as typeof wither.state.healthPoints },
      })),
    })
    const full = summoned.withers[0]!.state.healthPoints
    const send = (harness: MultiplayerClientHarness, revision: number, state: typeof summoned): void => {
      harness.receiveFrame(JSON.stringify({ _tag: 'WitherSnapshot', revision, snapshot: snapshotWitherRuntime(state) }))
    }

    it('plays when the server reports less health or a death, and not otherwise', async () => {
      const harness = await makeMultiplayerClientHarness()
      send(harness, 1, withHealth(full - 10))
      send(harness, 2, withHealth(full - 10))
      send(harness, 3, withHealth(full))
      expect(cues(harness)).toEqual([])

      send(harness, 4, withHealth(full - 10))
      expect(cues(harness)).toEqual(['entityHit'])

      send(harness, 5, { ...summoned, withers: [] })
      expect(cues(harness)).toEqual(['entityHit', 'entityHit'])
    })
  })

  describe('ender dragon hits', () => {
    const setUp = async (dimension: 'end' | 'overworld') => {
      const harness = await makeMultiplayerClientHarness()
      const base = harness.context.state.authoritativeEnderDragonSnapshot
      Object.assign(harness.context.services.currentChunkContext(), { dimension })
      const send = (revision: number, health: number): void => {
        harness.receiveFrame(JSON.stringify({ _tag: 'EnderDragonSnapshot', revision, snapshot: { ...base, health } }))
      }
      return { harness, send, full: base.health }
    }

    it('plays the hurt and hit cues when the server reports less health', async () => {
      const { harness, send, full } = await setUp('end')
      send(1, full - 10)
      send(2, full - 10)
      expect(cues(harness)).toEqual([])

      send(3, full - 20)

      expect(cues(harness)).toEqual(['entityHit'])
      expect(harness.calls.queueEndAudio).toEqual([{ cue: 'dragonHurt', position: at(1, 80, 2) }])
    })

    it('is silent outside the End', async () => {
      const { harness, send, full } = await setUp('overworld')
      send(1, full)
      send(2, full - 20)

      expect(cues(harness)).toEqual([])
      expect(harness.calls.queueEndAudio).toEqual([])
    })
  })
})

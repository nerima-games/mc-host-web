import { Effect, Result } from 'effect'
import { BlockAxis, blockPosition, position, PositionAxis } from '@nerima-games/mc-kernel'
import { BLOCK, END_PORTAL_BLOCK } from '@nerima-games/mc-worldgen'
import { describe, expect, it, vi } from 'vitest'

import { createPlayerUiRuntimeHarness } from './helpers/player-ui-runtime-harness'

type Overrides = NonNullable<Parameters<typeof createPlayerUiRuntimeHarness>[0]>
type Travel = Effect.Success<ReturnType<NonNullable<Overrides['drainEndPortalTravels']>>>[number]

const cell = (x: number, y: number, z: number) => blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))
const source = cell(120, 31, -40)
const intoTheEnd: Travel = {
  sourceDimension: 'overworld', sourcePosition: source, toDimension: 'end', destination: cell(0, 61, 0), arrival: undefined,
}
const outOfTheEnd: Travel = {
  sourceDimension: 'end', sourcePosition: cell(0, 64, 0), toDimension: 'overworld', destination: cell(0, 64, 0), arrival: undefined,
}

const walk = (travels: ReadonlyArray<Travel>, overrides: Overrides = {}) => {
  const restore = vi.fn<NonNullable<Overrides['restorePlayerForDimension']>>(() => Effect.void)
  const queueEndAudio = vi.fn()
  const { runtime, calls } = createPlayerUiRuntimeHarness({
    drainEndPortalTravels: () => Effect.succeed(travels),
    restorePlayerForDimension: restore,
    queueEndAudio,
    getOrCreateDimensionChunkContext: () => ({
      streamLoaded: new Set<string>(),
      chunkStore: { load: () => Effect.void },
    }) as never,
    ...overrides,
  })
  const platform = (x: number, z: number) => calls.writeBlocks.mock.calls
    .flatMap(([dimension, edits]) => dimension === 'end' ? edits : [])
    .find(({ position }) => position.x === x && position.y === 64 && position.z === z)?.block
  return { travel: Effect.runPromiseExit(runtime.applyEndPortalTravels()), restore, queueEndAudio, platform, writeBlocks: calls.writeBlocks }
}

describe('walking into an End portal', () => {
  it('builds the arrival platform and stands the player on it', async () => {
    const { travel, restore, queueEndAudio, platform } = walk([intoTheEnd])

    expect(await travel).toMatchObject({ _tag: 'Success' })
    expect([platform(-2, -2), platform(0, 0), platform(2, 2)]).toEqual([BLOCK.OBSIDIAN, BLOCK.OBSIDIAN, BLOCK.OBSIDIAN])
    expect(restore).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ feetPosition: { x: 0, y: 65, z: 0 }, yawRadians: Math.PI }), 'end',
    )
    expect(queueEndAudio).toHaveBeenCalledExactlyOnceWith('portalActivate', { x: 120, y: 31, z: -40 })
  })

  it('keeps an open exit portal and arrives beside it', async () => {
    const { travel, restore, platform } = walk([intoTheEnd], { getExitPortalMaterialized: () => true })

    expect(await travel).toMatchObject({ _tag: 'Success' })
    expect([platform(-1, -1), platform(0, 0), platform(1, 1)])
      .toEqual([END_PORTAL_BLOCK.PORTAL, END_PORTAL_BLOCK.PORTAL, END_PORTAL_BLOCK.PORTAL])
    expect(platform(2, 0)).toBe(BLOCK.OBSIDIAN)
    expect(restore).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ feetPosition: { x: 2.5, y: 65, z: 0.5 } }), 'end',
    )
  })

  it('returns the player to their respawn point from the exit portal', async () => {
    const respawnPoint = position(PositionAxis(212.5), PositionAxis(71), PositionAxis(-87.5))
    const { travel, restore, queueEndAudio, writeBlocks } = walk([outOfTheEnd], {
      respawnFeetPosition: () => Result.succeed(respawnPoint),
    })

    expect(await travel).toMatchObject({ _tag: 'Success' })
    expect(writeBlocks).not.toHaveBeenCalled()
    expect(restore).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ feetPosition: respawnPoint }), 'overworld',
    )
    expect(queueEndAudio).toHaveBeenCalledExactlyOnceWith('exitPortal', { x: 0, y: 64, z: 0 })
  })

  it('reports a failed arrival without moving the player or playing the sound', async () => {
    const { travel, restore, queueEndAudio } = walk([intoTheEnd], {
      writeBlocks: () => Effect.fail(new Error('conflict') as never),
    })

    expect(await travel).toMatchObject({ _tag: 'Failure' })
    expect(restore).not.toHaveBeenCalled()
    expect(queueEndAudio).not.toHaveBeenCalled()
  })
})

import { afterEach, describe, expect, it, vi } from 'vitest'
import { Effect } from 'effect'
import { END_PORTAL_BLOCK } from '@nerima-games/mc-worldgen'

import { createPlayerUiRuntimeHarness } from './helpers/player-ui-runtime-harness'

type Overrides = NonNullable<Parameters<typeof createPlayerUiRuntimeHarness>[0]>

const lookingAtThePortal: Overrides = {
  getMultiplayer: () => false,
  readBlockAt: () => Effect.succeed({ _tag: 'Block', block: END_PORTAL_BLOCK.PORTAL }),
}

describe('a failed End travel', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('keeps the player in the overworld when the End cannot be loaded', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const notify = vi.fn()
    const restore = vi.fn(() => Effect.void)
    const alignActiveDimension = vi.fn()
    const { runtime } = createPlayerUiRuntimeHarness({
      ...lookingAtThePortal,
      notify,
      alignActiveDimension,
      restorePlayerForDimension: restore,
      getEndPortalComplete: () => true,
      getOrCreateDimensionChunkContext: () => ({
        streamLoaded: new Set<string>(),
        chunkStore: { load: () => Effect.fail(new Error('unloadable')) },
      }) as never,
    })

    expect(await Effect.runPromise(runtime.useEndFeature())).toBe(true)
    expect(restore).toHaveBeenCalledExactlyOnceWith(expect.anything(), 'overworld')
    expect(notify).toHaveBeenCalledExactlyOnceWith('travelFailed')
    expect(alignActiveDimension).not.toHaveBeenCalled()
  })

  it('returns the player to the End when the way out fails', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const notify = vi.fn()
    const restore = vi.fn((_pose: unknown, dimension: string) =>
      dimension === 'overworld' ? Effect.fail(new Error('conflict') as never) : Effect.void)
    const alignActiveDimension = vi.fn()
    const { runtime } = createPlayerUiRuntimeHarness({
      ...lookingAtThePortal,
      notify,
      alignActiveDimension,
      restorePlayerForDimension: restore,
      getPlayerDimension: () => Effect.succeed('end'),
      getExitPortalMaterialized: () => true,
    })

    expect(await Effect.runPromise(runtime.useEndFeature())).toBe(true)
    expect(restore.mock.calls.map(([, dimension]) => dimension)).toEqual(['overworld', 'end'])
    expect(notify).toHaveBeenCalledExactlyOnceWith('travelFailed')
    expect(alignActiveDimension).not.toHaveBeenCalled()
  })
})

import { makeInMemoryStorage, StoragePort } from '@nerima-games/mc-save'
import { Context, Effect, Option } from 'effect'
import { describe, expect, it, vi } from 'vitest'
import {
  drainSettingsWrites,
  enqueueSettingsWrite,
  reportHostBootNotices,
  retrySettingsWrites,
} from '../apps/web/entrypoints/host-settings'
import type { SettingsWriteQueue } from '../apps/web/platform-adapters'
import { DEFAULT_PLAYER_SETTINGS, initialPlayerSettingsWrites, loadPlayerSettings } from '../apps/web/settings'

const emptyQueue = (): SettingsWriteQueue => ({ tail: Promise.resolve(), failure: undefined })

describe('settings write queue', () => {
  it('runs queued writes one after another and reports each success in order', async () => {
    const queue = emptyQueue()
    const events: Array<string> = []
    for (const name of ['first', 'second']) {
      enqueueSettingsWrite(
        queue,
        async () => { events.push(`write ${name}`) },
        () => { events.push(`saved ${name}`) },
        () => { events.push(`failed ${name}`) },
      )
    }

    await drainSettingsWrites(queue)

    expect(events).toEqual(['write first', 'saved first', 'write second', 'saved second'])
  })

  it('reports a failed write, rethrows it on drain, and clears it after a later success', async () => {
    const queue = emptyQueue()
    const failure = new Error('storage unavailable')
    const reported: Array<unknown> = []
    enqueueSettingsWrite(
      queue,
      () => Promise.reject(failure),
      () => { reported.push('saved') },
      (error) => { reported.push(error) },
    )

    await expect(drainSettingsWrites(queue)).rejects.toBe(failure)
    expect(reported).toEqual([failure])

    enqueueSettingsWrite(
      queue,
      async () => {},
      () => { reported.push('saved') },
      (error) => { reported.push(error) },
    )

    await expect(drainSettingsWrites(queue)).resolves.toBeUndefined()
    expect(reported).toEqual([failure, 'saved'])
  })
})

describe('retrying the settings write', () => {
  const applied = { ...DEFAULT_PLAYER_SETTINGS, sensitivity: 1.75 }
  const makeRetry = async (settingsWrites: SettingsWriteQueue, writeFailure?: Error) => {
    const storageContext = Context.make(StoragePort, await Effect.runPromise(makeInMemoryStorage))
    let writes = 0
    const runStorage = <A, E>(effect: Effect.Effect<A, E, never>): Promise<A> => {
      writes += 1
      return writeFailure === undefined ? Effect.runPromise(effect) : Promise.reject(writeFailure)
    }
    return {
      writes: () => writes,
      retry: () => retrySettingsWrites({ settingsWrites, runStorage, storageContext, getPlayerSettingsWrites: () => initialPlayerSettingsWrites(applied) }),
      stored: () => Effect.runPromise(Effect.provide(loadPlayerSettings(), storageContext)),
    }
  }

  it('writes the applied settings again after a failed write', async () => {
    const queue = emptyQueue()
    enqueueSettingsWrite(queue, () => Promise.reject(new Error('storage unavailable')), () => {}, () => {})
    const { retry, stored } = await makeRetry(queue)

    await expect(retry()).resolves.toBeUndefined()

    expect(queue.failure).toBeUndefined()
    expect((await stored()).sensitivity).toBe(1.75)
  })

  it('only drains a queue whose last write succeeded', async () => {
    const { retry, writes } = await makeRetry(emptyQueue())
    await expect(retry()).resolves.toBeUndefined()
    expect(writes()).toBe(0)
  })

  it('rejects when the settings still cannot be written', async () => {
    const queue = emptyQueue()
    enqueueSettingsWrite(queue, () => Promise.reject(new Error('first')), () => {}, () => {})
    const failure = new Error('second')
    const { retry } = await makeRetry(queue, failure)
    vi.spyOn(console, 'error').mockImplementationOnce(() => {})
    await expect(retry()).rejects.toBe(failure)
  })
})

describe('boot notices', () => {
  it('shows why the recipe pack was not used', () => {
    const reportError = vi.fn()
    reportHostBootNotices({ reportLoadFailure: vi.fn() }, { reportError }, undefined, Option.none(), Option.some('The recipe pack was not used.'))
    expect(reportError).toHaveBeenCalledExactlyOnceWith('The recipe pack was not used.')
  })
})

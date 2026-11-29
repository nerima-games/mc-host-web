import { describe, expect, it } from 'vitest'
import { drainSettingsWrites, enqueueSettingsWrite } from '../apps/web/entrypoints/host-settings'
import type { SettingsWriteQueue } from '../apps/web/platform-adapters'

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

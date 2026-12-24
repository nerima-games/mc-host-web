import { afterEach, describe, expect, it, vi } from 'vitest'
import { Cause, Effect, Exit, Option } from 'effect'

import { recoverTravel } from '../apps/web/entrypoints/host-travel-recovery'

const run = <A, E>(travel: Effect.Effect<A, E>, restore: Effect.Effect<void, string> = Effect.void) => {
  const restored = vi.fn()
  const report = vi.fn()
  return {
    restored,
    report,
    exit: Effect.runPromiseExit(recoverTravel(travel, Effect.sync(restored).pipe(Effect.andThen(restore)), report)),
  }
}

const reasonsOf = (exit: Exit.Exit<unknown, unknown>) => Exit.isFailure(exit) ? exit.cause.reasons : []

describe('recoverTravel', () => {
  afterEach(() => { vi.restoreAllMocks() })

  it('leaves a successful travel alone', async () => {
    const { exit, restored, report } = run(Effect.succeed(1))
    expect(await exit).toEqual(Exit.succeed(Option.some(1)))
    expect(restored).not.toHaveBeenCalled()
    expect(report).not.toHaveBeenCalled()
  })

  it('restores and reports a typed failure', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { exit, restored, report } = run(Effect.fail('unloadable'))
    expect(await exit).toEqual(Exit.succeed(Option.none()))
    expect(restored).toHaveBeenCalledOnce()
    expect(report).toHaveBeenCalledOnce()
  })

  it.each([
    ['a defect', Effect.die('broken')],
    ['an interrupt', Effect.interrupt],
  ])('restores and still fails on %s', async (_name, travel) => {
    const { exit, restored, report } = run(travel)
    expect(Exit.isFailure(await exit)).toBe(true)
    expect(restored).toHaveBeenCalledOnce()
    expect(report).not.toHaveBeenCalled()
  })

  it('keeps the travel cause first when the restore fails too', async () => {
    const { exit, report } = run(Effect.fail('unloadable'), Effect.fail('conflict'))
    expect(reasonsOf(await exit).filter(Cause.isFailReason).map((reason) => reason.error)).toEqual(['unloadable', 'conflict'])
    expect(report).not.toHaveBeenCalled()
  })
})

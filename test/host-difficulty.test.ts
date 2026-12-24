import { describe, expect, it, vi } from 'vitest'
import { Effect } from 'effect'
import { createHostDifficulty } from '../apps/web/entrypoints/host-difficulty'
import type { SessionDifficulty } from '../apps/web/session-persistence'

const harness = (difficulty: SessionDifficulty) => {
  const applied: Array<SessionDifficulty> = []
  const markDirty = vi.fn()
  const host = createHostDifficulty({
    metadata: { name: 'World', mode: 'survival', difficulty },
    survivalHunger: {
      setDifficulty: (next) => Effect.sync(() => { applied.push(next) }),
      snapshot: Effect.sync(() => ({ difficulty: applied.at(-1) ?? 'normal' })),
    },
    markDirty,
  })
  return { host, applied, markDirty }
}

describe('host difficulty', () => {
  it('applies the saved difficulty when the world opens without dirtying it', () => {
    const { host, applied, markDirty } = harness('hard')
    expect(applied).toEqual(['hard'])
    expect(host.difficulty()).toBe('hard')
    expect(markDirty).not.toHaveBeenCalled()
  })

  it('applies a change, publishes it with the next save and dirties the world once', () => {
    const { host, applied, markDirty } = harness('normal')
    host.setDifficulty('peaceful')
    host.setDifficulty('peaceful')
    expect(applied).toEqual(['normal', 'peaceful'])
    expect(host.sessionMetadata()).toEqual({ name: 'World', mode: 'survival', difficulty: 'peaceful' })
    expect(markDirty).toHaveBeenCalledTimes(1)
  })
})

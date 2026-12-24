import { afterEach, describe, expect, it } from 'vitest'
import { annotateQaStateChanges } from '../e2e/catalog/cases/measured.ts'

// The measuring fixture runs inside the browser through page.evaluate; here the
// page's globals are stubbed so that its own counter code is what runs.

type Stub = { seen?: readonly { stateChangingQaCommands?: number }[]; stored?: string }

const page = (stub: Stub) => ({
  evaluate: async (read: (key: string) => number, key: string): Promise<number> => {
    Object.assign(globalThis, {
      window: { __catalogQaSeen: stub.seen },
      sessionStorage: { getItem: (name: string) => (name === key ? (stub.stored ?? null) : null) },
    })
    return read(key)
  },
})

const failing = { evaluate: async (): Promise<number> => { throw new Error('SecurityError: sessionStorage is denied') } }

describe('annotateQaStateChanges', () => {
  afterEach(() => {
    Reflect.deleteProperty(globalThis, 'window')
    Reflect.deleteProperty(globalThis, 'sessionStorage')
  })

  it('reports the carried count plus the live transport, summed over pages', async () => {
    const annotations: { type: string; description?: string }[] = []
    await annotateQaStateChanges([
      page({ seen: [{ stateChangingQaCommands: 2 }, { stateChangingQaCommands: 3 }], stored: '4' }),
      page({ seen: [], stored: '1' }),
    ], annotations)
    expect(annotations).toEqual([{ type: 'qa-state-changes', description: '8' }])
  })

  it('reports 0 only for a page that was read and counted nothing', async () => {
    const annotations: { type: string; description?: string }[] = []
    await annotateQaStateChanges([page({ seen: [] })], annotations)
    expect(annotations).toEqual([{ type: 'qa-state-changes', description: '0' }])
  })

  it('reports no count when a page cannot be read, instead of 0', async () => {
    const annotations: { type: string; description?: string }[] = []
    await annotateQaStateChanges([page({ seen: [{ stateChangingQaCommands: 5 }] }), failing], annotations)
    expect(annotations.map((note) => note.type)).toEqual(['qa-state-changes-unreadable'])
    expect(annotations[0]!.description).toContain('SecurityError')
  })

  it('reports no count for a page that was never instrumented, instead of 0', async () => {
    const annotations: { type: string; description?: string }[] = []
    await annotateQaStateChanges([page({})], annotations)
    expect(annotations.map((note) => note.type)).toEqual(['qa-state-changes-unreadable'])
    expect(annotations[0]!.description).toContain('not instrumented')
  })

  it('reports no count when no page is open, instead of 0', async () => {
    const annotations: { type: string; description?: string }[] = []
    await annotateQaStateChanges([], annotations)
    expect(annotations.map((note) => note.type)).toEqual(['qa-state-changes-unreadable'])
  })

  it('keeps an unreadable verdict when a later call finds a readable page', async () => {
    const annotations: { type: string; description?: string }[] = [{ type: 'qa-state-changes-unreadable', description: 'SecurityError' }]
    await annotateQaStateChanges([page({ seen: [{ stateChangingQaCommands: 4 }] })], annotations)
    expect(annotations).toEqual([{ type: 'qa-state-changes-unreadable', description: 'SecurityError' }])
  })

  it('keeps an annotation the test wrote itself', async () => {
    const annotations = [{ type: 'qa-state-changes', description: '7' }]
    await annotateQaStateChanges([page({ seen: [{ stateChangingQaCommands: 9 }] })], annotations)
    expect(annotations).toEqual([{ type: 'qa-state-changes', description: '7' }])
  })
})

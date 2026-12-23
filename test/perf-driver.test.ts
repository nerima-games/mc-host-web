import { describe, expect, it } from 'vitest'
import { type DriverView, makeDriver } from '../perf/driver'

const playing: DriverView = { x: 8, z: 32, yaw: 0, pitch: -0.16, dead: false, paused: false, inventoryOpen: false, pointerLocked: true }

/** One step on a screen, recording what the driver did. */
const act = async (view: Partial<DriverView>, clickFails = false): Promise<Array<string>> => {
  const actions: Array<string> = []
  const driver = makeDriver({
    click: async (target) => {
      actions.push(`click ${target}`)
      if (clickFails) { throw new Error('covered') }
    },
    observe: async () => ({ ...playing, ...view }),
    setButton: async () => {},
    setKey: async (code, down) => { if (down) { actions.push(code) } },
    turn: async () => {},
    wait: async () => {},
  })
  await driver.step()
  return actions
}

describe('soak driver', () => {
  it.each([
    ['a dead player', { dead: true }, ['click respawn']],
    ['an open inventory', { inventoryOpen: true, pointerLocked: false }, ['KeyE']],
    ['a paused game', { paused: true, pointerLocked: false }, ['click resume']],
    ['a lost pointer lock', { pointerLocked: false }, ['click canvas']],
  ] satisfies ReadonlyArray<readonly [string, Partial<DriverView>, Array<string>]>)('leaves the screen of %s', async (_name, view, expected) => {
    expect(await act(view)).toEqual(expected)
  })

  it('presses Escape when something covers the canvas', async () => {
    expect(await act({ pointerLocked: false }, true)).toEqual(['click canvas', 'Escape'])
  })

  it('walks when no screen is in the way', async () => {
    expect(await act({})).toEqual(['KeyW'])
  })
})

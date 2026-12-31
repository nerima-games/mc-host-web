import { describe, expect, it } from 'vitest'

import { createHostSessionOverlays, playTimeText, sleepOverlayModel, type SleepFrame } from '../apps/web/entrypoints/host-session-overlays'
import { createOverlayDom, type FakeElement } from './helpers/overlay-dom'

const mount = () => {
  const dom = createOverlayDom()
  let releases = 0
  let credits = 0
  const overlays = createHostSessionOverlays({
    factory: dom.factory,
    parent: dom.parent,
    language: () => 'ja',
    motion: () => 'full',
    openCredits: () => { credits += 1 },
    releasePointer: () => { releases += 1 },
  })
  return {
    overlays,
    byTestId: dom.byTestId,
    root: (): FakeElement => dom.screen('S18'),
    screen: dom.screen,
    releases: () => releases,
    credits: () => credits,
  }
}

const AWAKE: SleepFrame = { sleeping: false, asleep: 0, required: 1, awake: [], deltaSecs: 1 }
const ASLEEP: SleepFrame = { ...AWAKE, sleeping: true, asleep: 1 }

describe('sleepOverlayModel', () => {
  it('shows nothing while awake without a refusal', () => {
    expect(sleepOverlayModel(AWAKE, 0, undefined, 'ja')).toBeUndefined()
  })

  it.each([
    ['not-night-or-thunder', { reason: 'NotNight' }],
    ['too-far', { reason: 'TooFar' }],
    ['obstructed', { reason: 'Obstructed' }],
    ['wrong-dimension', { reason: 'WrongDimension' }],
    ['danger-nearby', { reason: 'MonstersNearby', radius: 8 }],
  ] as const)('names the %s refusal', (reason, block) => {
    expect(sleepOverlayModel(AWAKE, 0, reason, 'ja')).toEqual({ state: 'blocked', block })
  })

  it('waits for the players still awake', () => {
    expect(sleepOverlayModel({ ...ASLEEP, required: 3, awake: ['A', 'B'] }, 1, undefined, 'ja'))
      .toEqual({ state: 'waiting', asleep: 1, total: 3, awake: 'A、B' })
  })

  it('caps the progress at morning', () => {
    expect(sleepOverlayModel(ASLEEP, 2.5, undefined, 'ja')).toEqual({ state: 'sleeping', progress: 0.5, secs: 5 })
    expect(sleepOverlayModel(ASLEEP, 9, undefined, 'ja')).toEqual({ state: 'sleeping', progress: 1, secs: 5 })
  })
})

describe('createHostSessionOverlays', () => {
  it('takes input and the pointer once per sleep', () => {
    const { overlays, releases } = mount()
    overlays.sleep.update(AWAKE)
    expect(overlays.modal.isOpen()).toBe(false)
    overlays.sleep.update(ASLEEP)
    overlays.sleep.update(ASLEEP)
    expect(overlays.modal.isOpen()).toBe(true)
    expect(releases()).toBe(1)
  })

  it('reports one wake request for the button or Escape, and none while awake', () => {
    const { overlays, byTestId } = mount()
    overlays.modal.dismiss()
    expect(overlays.sleep.takeWakeRequest()).toBe(false)
    overlays.sleep.update(ASLEEP)
    const click = byTestId('btn-S18-wake').listeners.get('click')
    if (typeof click !== 'function') throw new Error('wake has no click listener')
    click(new Event('click'))
    expect(overlays.sleep.takeWakeRequest()).toBe(true)
    expect(overlays.sleep.takeWakeRequest()).toBe(false)
    overlays.modal.dismiss()
    expect(overlays.sleep.takeWakeRequest()).toBe(true)
  })

  it('keeps a refusal on screen for three seconds without taking input', () => {
    const { overlays, root } = mount()
    overlays.sleep.refuse('too-far')
    overlays.sleep.update(AWAKE)
    overlays.sleep.update(AWAKE)
    expect(root().attributes.get('data-screen-state')).toBe('blocked')
    expect(root().attributes.has('hidden')).toBe(false)
    expect(overlays.modal.isOpen()).toBe(false)
    overlays.sleep.update(AWAKE)
    expect(root().attributes.has('hidden')).toBe(true)
  })

  it('lets only the second use of the same bed through', () => {
    const { overlays } = mount()
    expect(overlays.sleep.confirmBedUse('nether:1,2,3')).toBe(false)
    expect(overlays.sleep.confirmBedUse('nether:4,5,6')).toBe(false)
    expect(overlays.sleep.confirmBedUse('nether:4,5,6')).toBe(true)
    expect(overlays.sleep.confirmBedUse('nether:4,5,6')).toBe(false)
  })
})

describe('travel overlay', () => {
  it('holds the actual completed progress for a capture until normal progress resumes', () => {
    const { overlays, screen } = mount()
    const arrival = { destination: 'end', x: 0, z: 0 } as const
    overlays.travel.begin(arrival)
    overlays.travel.progress(9, 9, true)
    expect(overlays.travel.pending()).toEqual(arrival)
    expect(screen('S25').attributes.has('hidden')).toBe(false)
    expect((screen('S25').children[2] as FakeElement).textContent).toContain('9 / 9')
    overlays.travel.progress(9, 9)
    expect(overlays.travel.pending()).toBeUndefined()
    expect(screen('S25').attributes.has('hidden')).toBe(true)
  })

  it('holds one arrival until every chunk is resident', () => {
    const { overlays, screen } = mount()
    const arrival = { destination: 'nether', x: 12.5, z: -3.5 } as const
    overlays.travel.begin(arrival)
    overlays.travel.progress(4, 9)
    expect(overlays.travel.pending()).toEqual(arrival)
    expect(screen('S25').attributes.get('data-screen-state')).toBe('nether')
    overlays.travel.portalWait(undefined)
    expect(screen('S25').attributes.has('hidden')).toBe(false)
    overlays.travel.progress(9, 9)
    expect(overlays.travel.pending()).toBeUndefined()
    expect(screen('S25').attributes.has('hidden')).toBe(true)
  })

  it('shows the portal wait only while the player stands in a portal', () => {
    const { overlays, screen } = mount()
    overlays.travel.portalWait(1.5)
    expect(screen('S25').attributes.get('data-screen-state')).toBe('portalWait')
    overlays.travel.portalWait(undefined)
    expect(screen('S25').attributes.has('hidden')).toBe(true)
  })
})

describe('ending overlay', () => {
  it('holds input until the player returns, and Escape leaves it open', () => {
    const { overlays, byTestId, releases, credits } = mount()
    overlays.ending.show({ playTicks: 90_000, days: 3, blocksMined: 12, deaths: 1 })
    expect(releases()).toBe(1)
    overlays.modal.dismiss()
    expect(overlays.ending.isOpen()).toBe(true)
    expect(overlays.modal.isOpen()).toBe(true)
    for (const id of ['btn-S26-credits', 'btn-S26-return']) {
      const click = byTestId(id).listeners.get('click')
      if (typeof click !== 'function') throw new Error(`${id} has no click listener`)
      click(new Event('click'))
    }
    expect(credits()).toBe(1)
    expect(overlays.ending.isOpen()).toBe(false)
  })

  it('writes the play time in hours and minutes', () => {
    expect(playTimeText(90_000, 'ja')).toBe('1時間15分')
    expect(playTimeText(1199, 'en')).toBe('0h 0m')
  })
})

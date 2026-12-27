import { EntityId, PlayerId, type AuthoritativeEntityState } from '@nerima-games/mx-multiplayer'
import { describe, expect, it, vi } from 'vitest'
import { createHostNetworkVehicles, portalUseOnFoot } from '../apps/web/entrypoints/host-network-vehicles'

const boat = (id: string, x: number, occupant: string | null = null): AuthoritativeEntityState => ({
  _tag: 'vehicle',
  entityId: EntityId.make(id),
  vehicleType: 'boat',
  at: { x, y: 64, z: 0.5 },
  occupant: occupant === null ? null : PlayerId.make(occupant),
})
const feet = { x: 0.5, y: 64, z: 0.5 }

const setup = (initial: ReadonlyArray<AuthoritativeEntityState>, player: string | null = 'alice') => {
  const entities = new Map<string, AuthoritativeEntityState>()
  const place = (...states: ReadonlyArray<AuthoritativeEntityState>): void => {
    for (const state of states) entities.set(state.entityId, state)
  }
  place(...initial)
  const sendEntityCommand = vi.fn()
  const vehicles = createHostNetworkVehicles({ entities, player: () => player ?? undefined, sendEntityCommand })
  const actions = () => sendEntityCommand.mock.calls.map(([command]) => [command.entityId, command.action])
  return { vehicles, place, actions }
}

describe('vehicles the server owns', () => {
  it('boards the nearest free vehicle within two blocks', () => {
    const { vehicles, actions } = setup([boat('far', 2.4), boat('near', 1.5), boat('taken', 0.6, 'bob')])
    expect(vehicles.board(feet)).toBe(true)
    expect(actions()).toEqual([['near', 'mount']])

    const outOfReach = setup([boat('far', 2.6), boat('taken', 0.6, 'bob')])
    expect(outOfReach.vehicles.board(feet)).toBe(false)
    expect(outOfReach.actions()).toEqual([])
  })

  it('rides only what the server says this player occupies', () => {
    const { vehicles, place } = setup([boat('boat', 0.5), boat('other', 1.5, 'bob')])
    expect(vehicles.ridden()).toBeUndefined()
    place(boat('boat', 0.5, 'alice'))
    expect(vehicles.ridden()).toEqual({ id: 'boat', position: { x: 0.5, y: 64, z: 0.5 } })
    expect(setup([boat('boat', 0.5, 'alice')], null).vehicles.ridden()).toBeUndefined()
  })

  it('moves at most four times a second, and only while riding', () => {
    const { vehicles, place, actions } = setup([boat('boat', 0.5)])
    vehicles.drive(1, 1)
    expect(actions()).toEqual([])
    place(boat('boat', 0.5, 'alice'))
    for (const [throttle, nowSecs] of [[0, 1], [1, 1], [1, 1.125], [-1, 1.25]] as const) vehicles.drive(throttle, nowSecs)
    expect(actions()).toEqual([
      ['boat', { _tag: 'move', direction: 'forward' }],
      ['boat', { _tag: 'move', direction: 'backward' }],
    ])
  })

  it('runs the follow-up once, after the server has freed the vehicle', () => {
    const { vehicles, place, actions } = setup([boat('boat', 0.5, 'alice')])
    const next = vi.fn()
    expect(vehicles.leave(next)).toBe(true)
    expect(actions()).toEqual([['boat', 'dismount']])
    vehicles.settle(false)
    expect(next).not.toHaveBeenCalled()
    place(boat('boat', 0.5))
    vehicles.settle(false)
    vehicles.settle(false)
    expect(next).toHaveBeenCalledOnce()
    expect(vehicles.leave(next)).toBe(false)
  })

  it('stops moving from the request to leave until the server has freed the vehicle', () => {
    const { vehicles, place, actions } = setup([boat('boat', 0.5, 'alice')])
    vehicles.leave()
    vehicles.settle(false)
    vehicles.drive(1, 1)
    expect(actions()).toEqual([['boat', 'dismount']])
    place(boat('boat', 0.5))
    vehicles.settle(false)
    place(boat('boat', 0.5, 'alice'))
    vehicles.drive(1, 2)
    expect(actions()).toHaveLength(2)
  })

  it('enters a portal at once on foot, and only after leaving from a vehicle', () => {
    const { vehicles, place, actions } = setup([boat('boat', 0.5, 'alice')])
    const send = vi.fn(() => false)
    const enter = portalUseOnFoot(vehicles, send)
    const portal = { x: 1, y: 64, z: 2 }
    expect(enter(portal, 'NetherPortalUseCommand')).toBe(true)
    expect(actions()).toEqual([['boat', 'dismount']])
    expect(send).not.toHaveBeenCalled()
    place(boat('boat', 0.5))
    vehicles.settle(false)
    expect(send.mock.calls).toEqual([[portal, 'NetherPortalUseCommand']])

    expect(enter(portal, 'EndPortalUseCommand')).toBe(false)
    expect(send).toHaveBeenLastCalledWith(portal, 'EndPortalUseCommand')
  })

  it('drops the follow-up of a player who died meanwhile', () => {
    const { vehicles, place } = setup([boat('boat', 0.5, 'alice')])
    const next = vi.fn()
    vehicles.leave(next)
    vehicles.settle(true)
    place(boat('boat', 0.5))
    vehicles.settle(false)
    expect(next).not.toHaveBeenCalled()
  })
})

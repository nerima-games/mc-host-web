import { createMutableState, type MutableState } from '../mutable-state'
import { BlockAxis, blockPosition, type BlockId, type BlockPosition } from '@nerima-games/mc-kernel'
import { Option } from 'effect'

import type { PlatformAdapters } from '../platform-adapters'
import type { PersistedLeverState, SessionState } from '../session-persistence'
import { createPressurePlateObservation, type PressurePlateObservation } from '../pressure-plate-observation'

type Dimension = SessionState['dimension']

// The host's redstone positions are plain {x,y,z}; the kernel's BlockPosition
// brands each axis, so they need this conversion before a chunkStore read or write.
// Callers pass block-cell coordinates, which are always integers.
export const asBlockPosition = (position: { readonly x: number; readonly y: number; readonly z: number }): BlockPosition =>
  blockPosition(BlockAxis(position.x), BlockAxis(position.y), BlockAxis(position.z))

export const leverKeyOf = (lever: Pick<PersistedLeverState, 'dimension' | 'position'>): string =>
  JSON.stringify([lever.dimension, lever.position.x, lever.position.y, lever.position.z])

export type HostRedstoneState = {
  readonly redstoneDirty: MutableState<boolean>
  readonly leverStates: Map<string, PersistedLeverState>
  readonly comparatorModes: Map<string, 'compare' | 'subtract'>
  readonly observerInputs: Map<string, number>
  readonly observerPulses: Map<string, number>
  readonly poweredRails: Set<string>
  readonly pressurePlateOccupancy: Map<string, {
    readonly dimension: Dimension
    readonly position: { readonly x: number; readonly y: number; readonly z: number }
    readonly occupied: boolean
  }>
  readonly redstoneLampTransitionLog: Map<string, Array<{ readonly lit: boolean; readonly writtenBlock: BlockId | null }>>
  readonly pressurePlateObservation: PressurePlateObservation
}

/** The redstone bookkeeping the host keeps beside mx-redstone's graph; only the levers persist. */
export const createHostRedstoneState = (loadedSession: PlatformAdapters['loadedSession']): HostRedstoneState => {
  const leverStates = new Map<string, PersistedLeverState>(
    (Option.isSome(loadedSession) ? loadedSession.value.state.redstone.levers : [])
      .map((lever) => [leverKeyOf(lever), lever]),
  )
  const comparatorModes = new Map<string, 'compare' | 'subtract'>()
  const observerInputs = new Map<string, number>()
  const observerPulses = new Map<string, number>()
  const poweredRails = new Set<string>()
  // A plate's occupancy is a fact about entities, which mx-redstone deliberately
  // does not own (see @nerima-games/mx-redstone's domain/pressure-plate.ts) —
  // this host computes it from the player's AABB and hands the graph only the
  // `active` bit a lever's own player-driven flag would carry. Cached here
  // rather than recomputed inside syncRedstoneSnapshot because that scan only
  // runs when `redstoneDirty`, and the player walking onto a plate does not by
  // itself dirty anything; the per-frame check below is what notices the edge
  // and requests the resync.
  const pressurePlateOccupancy = new Map<string, {
    readonly dimension: Dimension
    readonly position: { readonly x: number; readonly y: number; readonly z: number }
    readonly occupied: boolean
  }>()
  // A drained lamp transition is a one-shot event; the QA surface needs a durable
  // record of it, not another live read of block state, because some pulses
  // (the observer's 2-tick / 0.2s window) are shorter than a single QA round trip.
  // `writtenBlock` is a read-after-write confirmation, kept separate from `lit`
  // so "the event fired" and "the write landed" stay two distinguishable claims.
  const redstoneLampTransitionLog = new Map<string, Array<{ readonly lit: boolean; readonly writtenBlock: BlockId | null }>>()
  return {
    redstoneDirty: createMutableState(true),
    leverStates,
    comparatorModes,
    observerInputs,
    observerPulses,
    poweredRails,
    pressurePlateOccupancy,
    redstoneLampTransitionLog,
    pressurePlateObservation: createPressurePlateObservation(),
  }
}

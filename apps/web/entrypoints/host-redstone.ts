import { createMutableState, type MutableState } from '../mutable-state'
import { BlockAxis, blockPosition, type BlockId, type BlockPosition } from '@nerima-games/mc-kernel'
import { Option } from 'effect'

import type { PlatformAdapters } from '../platform-adapters'
import type { PersistedLeverState, PersistedRedstoneOutput, SessionState } from '../session-persistence'
import { createPressurePlateObservation, type PressurePlateObservation } from '../pressure-plate-observation'

type Dimension = SessionState['dimension']

// The host's redstone positions are plain {x,y,z}; the kernel's BlockPosition
// brands each axis, so they need this conversion before a chunkStore read or write.
// Callers pass block-cell coordinates, which are always integers.
export const asBlockPosition = (position: { readonly x: number; readonly y: number; readonly z: number }): BlockPosition =>
  blockPosition(BlockAxis(position.x), BlockAxis(position.y), BlockAxis(position.z))

export const leverKeyOf = (lever: Pick<PersistedLeverState, 'dimension' | 'position'>): string =>
  JSON.stringify([lever.dimension, lever.position.x, lever.position.y, lever.position.z])

/** `lit` is whether the lamp or powered rail turned on, `atSecs` the simulation time it did. */
export type RedstoneTransitionRecord = {
  readonly lit: boolean
  readonly writtenBlock: BlockId | null
  readonly atSecs: number
}

export type HostRedstoneState = {
  readonly redstoneDirty: MutableState<boolean>
  readonly leverStates: Map<string, PersistedLeverState>
  /** What each repeater, comparator and torch gave when its circuit was last synced or saved. */
  readonly redstoneOutputs: Map<string, PersistedRedstoneOutput>
  readonly poweredRails: Set<string>
  readonly pressurePlateOccupancy: Map<string, {
    readonly dimension: Dimension
    readonly position: { readonly x: number; readonly y: number; readonly z: number }
    readonly occupied: boolean
  }>
  readonly redstoneLampTransitionLog: Map<string, Array<RedstoneTransitionRecord>>
  readonly pressurePlateObservation: PressurePlateObservation
}

/** The redstone bookkeeping the host keeps beside mx-redstone's graph; the levers and the outputs persist. */
export const createHostRedstoneState = (loadedSession: PlatformAdapters['loadedSession']): HostRedstoneState => {
  const leverStates = new Map<string, PersistedLeverState>(
    (Option.isSome(loadedSession) ? loadedSession.value.state.redstone.levers : [])
      .map((lever) => [leverKeyOf(lever), lever]),
  )
  const redstoneOutputs = new Map<string, PersistedRedstoneOutput>(
    (Option.isSome(loadedSession) ? loadedSession.value.state.redstone.outputs : [])
      .map((output) => [leverKeyOf(output), output]),
  )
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
  const redstoneLampTransitionLog = new Map<string, Array<RedstoneTransitionRecord>>()
  return {
    redstoneDirty: createMutableState(true),
    leverStates,
    redstoneOutputs,
    poweredRails,
    pressurePlateOccupancy,
    redstoneLampTransitionLog,
    pressurePlateObservation: createPressurePlateObservation(),
  }
}

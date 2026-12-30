import { BlockAxis, blockPosition, blockTypeOfId, propertyOfBlockId, type BlockId } from '@nerima-games/mc-kernel'
import { EYE_LEVEL_OFFSET, PLAYER_HALF_HEIGHT, PLAYER_HALF_WIDTH, SUFFOCATION_EYE_HALF_WIDTH, type EnvironmentalContact } from '@nerima-games/mx-gameplay'
import { Effect, Result } from 'effect'

import type { DimensionChunkContext } from '../chunk-streaming'
import type { SessionPosition } from '../session-persistence'
import { hostBlockShapesAt } from './host-physics'

type EnvironmentalContactCell = EnvironmentalContact & {
  readonly position: { readonly x: number; readonly y: number; readonly z: number }
}

export const createHostEnvironmentalContacts = (currentChunkStore: DimensionChunkContext['chunkStore']): {
  readonly isStandingOnCell: (feetPosition: { readonly x: number; readonly y: number; readonly z: number }, x: number, y: number, z: number) => boolean
  readonly environmentalContactCellsForPose: (pose: { readonly feetPosition: SessionPosition }) => ReadonlyArray<EnvironmentalContactCell>
  readonly environmentalContactsForPose: (pose: { readonly feetPosition: SessionPosition }) => ReadonlyArray<EnvironmentalContact>
  /** The blocks of every loaded cell that the square around the eyes touches. */
  readonly eyeBlocksForPose: (pose: { readonly feetPosition: SessionPosition }) => ReadonlyArray<BlockId>
} => {
  // Keep boundary contact behavior aligned with mc-physics collision tests.
  const physicsContactEpsilon = 1e-9
  const intervalOverlap = (
    minA: number,
    maxA: number,
    minB: number,
    maxB: number,
  ): number => Math.min(maxA, maxB) - Math.max(minA, minB)
  const intervalGap = (
    minA: number,
    maxA: number,
    minB: number,
    maxB: number,
  ): number => Math.max(minB - maxA, minA - maxB, 0)
  const overlapsUnitCell = (
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
    minZ: number,
    maxZ: number,
    x: number,
    y: number,
    z: number,
  ): boolean =>
    intervalOverlap(minX, maxX, x, x + 1) > 0 &&
    intervalOverlap(minY, maxY, y, y + 1) > 0 &&
    intervalOverlap(minZ, maxZ, z, z + 1) > 0
  // "Standing on" is contact with a cell's TOP FACE, not volume overlap —
  // unlike lava/cactus, which a player is immersed IN, a grounded player's
  // feet rest exactly at the surface of whatever supports them, never inside
  // it. Now that simPhysicsConfig resolves each block's real registry
  // collisionShape (a plate included), that surface is no longer always
  // `cell.y + 1` — a plate's is `cell.y + PRESSURE_PLATE_SHAPE.maxY` — so the
  // top height is read from the same shape table mc-physics's own resolver
  // consults, rather than assumed.
  const restingContactEpsilon = 1e-3
  const isStandingOnCell = (
    feetPosition: { readonly x: number; readonly y: number; readonly z: number },
    x: number,
    y: number,
    z: number,
  ): boolean => {
    // Callers pass pressure-plate block cells, which are always integers.
    const reading = Effect.runSync(currentChunkStore.getBlock(blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))))
    if (reading._tag !== 'Block') return false
    const shapes = Result.getOrThrow(hostBlockShapesAt(currentChunkStore, x, y, z))
    return shapes.some((shape) => (
      intervalOverlap(
        feetPosition.x - PLAYER_HALF_WIDTH,
        feetPosition.x + PLAYER_HALF_WIDTH,
        shape.minX,
        shape.maxX,
      ) > 0 &&
      intervalOverlap(
        feetPosition.z - PLAYER_HALF_WIDTH,
        feetPosition.z + PLAYER_HALF_WIDTH,
        shape.minZ,
        shape.maxZ,
      ) > 0 &&
      Math.abs(feetPosition.y - shape.maxY) < restingContactEpsilon
    ))
  }
  const touchesCactusHorizontalSide = (
    minX: number,
    maxX: number,
    minY: number,
    maxY: number,
    minZ: number,
    maxZ: number,
    x: number,
    y: number,
    z: number,
  ): boolean => {
    if (intervalOverlap(minY, maxY, y, y + 1) <= physicsContactEpsilon) {
      return false
    }
    const overlapsX = intervalOverlap(minX, maxX, x, x + 1) > physicsContactEpsilon
    const overlapsZ = intervalOverlap(minZ, maxZ, z, z + 1) > physicsContactEpsilon
    return (
      (intervalGap(minX, maxX, x, x + 1) <= physicsContactEpsilon && overlapsZ) ||
      (intervalGap(minZ, maxZ, z, z + 1) <= physicsContactEpsilon && overlapsX)
    )
  }
  const environmentalContactCellsForPose = (
    pose: { readonly feetPosition: SessionPosition },
  ): ReadonlyArray<EnvironmentalContactCell> => {
    const minX = pose.feetPosition.x - PLAYER_HALF_WIDTH
    const maxX = pose.feetPosition.x + PLAYER_HALF_WIDTH
    const minY = pose.feetPosition.y
    const maxY = pose.feetPosition.y + PLAYER_HALF_HEIGHT * 2
    const minZ = pose.feetPosition.z - PLAYER_HALF_WIDTH
    const maxZ = pose.feetPosition.z + PLAYER_HALF_WIDTH
    const contacts: Array<EnvironmentalContactCell> = []

    for (
      let x = Math.floor(minX - physicsContactEpsilon);
      x < Math.ceil(maxX + physicsContactEpsilon);
      x += 1
    ) {
      for (let y = Math.floor(minY); y < Math.ceil(maxY); y += 1) {
        for (
          let z = Math.floor(minZ - physicsContactEpsilon);
          z < Math.ceil(maxZ + physicsContactEpsilon);
          z += 1
        ) {
          const reading = Effect.runSync(currentChunkStore.getBlock(blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))))
          if (reading._tag !== 'Block') continue
          // A chunk-store BlockId is already validated and the static registry always builds.
          const block = Result.getOrThrow(blockTypeOfId(reading.block))
          if (block !== 'lava' && block !== 'cactus') continue
          const contactDamage = Result.getOrThrow(propertyOfBlockId(reading.block, 'contactDamage'))
          if (contactDamage === undefined) continue
          if (
            block === 'lava' &&
            !overlapsUnitCell(minX, maxX, minY, maxY, minZ, maxZ, x, y, z)
          ) {
            continue
          }
          if (
            block === 'cactus' &&
            !touchesCactusHorizontalSide(
              minX,
              maxX,
              minY,
              maxY,
              minZ,
              maxZ,
              x,
              y,
              z,
            )
          ) {
            continue
          }
          contacts.push({ position: { x, y, z }, block, contactDamage })
        }
      }
    }
    return contacts
  }
  const environmentalContactsForPose = (
    pose: { readonly feetPosition: SessionPosition },
  ): ReadonlyArray<EnvironmentalContact> => {
    const contactsByBlock = new Map<EnvironmentalContact['block'], EnvironmentalContact>()
    for (const { block, contactDamage } of environmentalContactCellsForPose(pose)) {
      contactsByBlock.set(block, { block, contactDamage })
    }
    return [...contactsByBlock.values()]
  }
  const eyeBlocksForPose = ({ feetPosition }: { readonly feetPosition: SessionPosition }): ReadonlyArray<BlockId> => {
    const eyeY = feetPosition.y + EYE_LEVEL_OFFSET
    const y = Math.floor(eyeY)
    const blocks: Array<BlockId> = []
    for (let x = Math.floor(feetPosition.x - SUFFOCATION_EYE_HALF_WIDTH); x < Math.ceil(feetPosition.x + SUFFOCATION_EYE_HALF_WIDTH); x += 1) {
      for (let z = Math.floor(feetPosition.z - SUFFOCATION_EYE_HALF_WIDTH); z < Math.ceil(feetPosition.z + SUFFOCATION_EYE_HALF_WIDTH); z += 1) {
        const reading = Effect.runSync(currentChunkStore.getBlock(blockPosition(BlockAxis(x), BlockAxis(y), BlockAxis(z))))
        if (reading._tag !== 'Block') continue
        const shapes = Result.getOrThrow(hostBlockShapesAt(currentChunkStore, x, y, z))
        if (shapes.some((shape) =>
          intervalOverlap(feetPosition.x - SUFFOCATION_EYE_HALF_WIDTH, feetPosition.x + SUFFOCATION_EYE_HALF_WIDTH, shape.minX, shape.maxX) > 0
          && intervalOverlap(feetPosition.z - SUFFOCATION_EYE_HALF_WIDTH, feetPosition.z + SUFFOCATION_EYE_HALF_WIDTH, shape.minZ, shape.maxZ) > 0
          && eyeY >= shape.minY && eyeY < shape.maxY
        )) blocks.push(reading.block)
      }
    }
    return blocks
  }
  return { isStandingOnCell, environmentalContactCellsForPose, environmentalContactsForPose, eyeBlocksForPose }
}

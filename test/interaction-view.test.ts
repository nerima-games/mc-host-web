import { BlockAxis, blockIdOf, blockPosition, blockPositionKeyOf, type BlockType } from '@nerima-games/mc-kernel'
import type { MiningProgressState } from '@nerima-games/mx-gameplay'
import { Option, Result } from 'effect'
import * as THREE from 'three'
import { describe, expect, it } from 'vitest'

import { createHostInteractionRenderer, handKindOf, interactionTargetOf } from '../apps/web/interaction-view'

const CELL = blockPosition(BlockAxis(3), BlockAxis(64), BlockAxis(-5))
const idOf = (block: BlockType) => Option.getOrThrow(blockIdOf(block))
const halfMined = (cell: typeof CELL): MiningProgressState => ({
  blockKey: blockPositionKeyOf(cell),
  blockId: idOf('stone'),
  elapsedSecs: 1,
  requiredSecs: 2,
  accumulatedWork: 0.5,
  completed: false,
})
const outlineBounds = (renderer: ReturnType<typeof createHostInteractionRenderer>): THREE.Box3 =>
  new THREE.Box3().setFromObject(renderer.sceneObject as THREE.Object3D)
const createRenderer = () => createHostInteractionRenderer(new THREE.DataTexture(new Uint8Array(4), 1, 1))

describe('the held item', () => {
  it.each([
    [undefined, 'arm'],
    ['stone', 'block'],
    ['iron_sword', 'weapon'],
    ['bow', 'weapon'],
    ['iron_pickaxe', 'tool'],
    ['iron_hoe', 'tool'],
    ['bread', 'food'],
    ['honey_bottle', 'food'],
    ['water_bottle', 'potion'],
    ['potion_of_healing', 'potion'],
    ['stick', 'utility'],
  ] as const)('shows %s as %s', (item, kind) => {
    expect(handKindOf(item)).toBe(kind)
  })
})

describe('the target', () => {
  it('counts only the mining of the targeted block', () => {
    const elsewhere = blockPosition(BlockAxis(4), BlockAxis(64), BlockAxis(-5))
    expect(interactionTargetOf(CELL, idOf('stone'), halfMined(CELL))?.miningFraction).toBe(0.5)
    expect(interactionTargetOf(CELL, idOf('stone'), halfMined(elsewhere))?.miningFraction).toBe(0)
    expect(interactionTargetOf(CELL, idOf('stone'), null)?.miningFraction).toBe(0)
  })

  it('leaves fluids without an outline', () => {
    expect(interactionTargetOf(CELL, idOf('water'), null)).toBeUndefined()
    expect(interactionTargetOf(CELL, idOf('lava'), null)).toBeUndefined()
  })
})

describe('the interaction renderer', () => {
  it('outlines the block at its position and in its shape', () => {
    const renderer = createRenderer()
    const target = interactionTargetOf(CELL, idOf('lily_pad'), null)
    expect(Result.getOrThrow(renderer.update({ heldItem: undefined, target }))).toBe(0)
    const { min, max } = outlineBounds(renderer)
    expect(min.x).toBeCloseTo(3 + 1 / 16, 1)
    expect(max.x).toBeCloseTo(4 - 1 / 16, 1)
    expect(max.y - min.y).toBeLessThan(0.1)
    renderer.dispose()
  })

  it('adds the cracks while the target is mined and removes everything without a target', () => {
    const renderer = createRenderer()
    const scene = renderer.sceneObject as THREE.Object3D
    Result.getOrThrow(renderer.update({ heldItem: undefined, target: interactionTargetOf(CELL, idOf('stone'), null) }))
    expect(scene.children).toHaveLength(1)
    const stage = Result.getOrThrow(renderer.update({ heldItem: undefined, target: interactionTargetOf(CELL, idOf('stone'), halfMined(CELL)) }))
    expect(stage).toBe(5)
    expect(scene.children).toHaveLength(2)
    Result.getOrThrow(renderer.update({ heldItem: undefined, target: undefined }))
    expect(scene.children).toHaveLength(0)
    renderer.dispose()
  })

  it('keeps the drawn objects while the view stays the same', () => {
    const renderer = createRenderer()
    const view = { heldItem: 'stone', target: interactionTargetOf(CELL, idOf('stone'), null) } as const
    Result.getOrThrow(renderer.update(view))
    const [outline] = (renderer.sceneObject as THREE.Object3D).children
    Result.getOrThrow(renderer.update({ ...view }))
    expect((renderer.sceneObject as THREE.Object3D).children[0]).toBe(outline)
    renderer.dispose()
  })
})

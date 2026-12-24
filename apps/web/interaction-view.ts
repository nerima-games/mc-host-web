import {
  blockIdOf,
  blockPositionKeyOf,
  foodComponentOf,
  isBlockType,
  itemToolComponentOf,
  type BlockId,
  type BlockPosition,
  type ItemType,
} from '@nerima-games/mc-kernel'
import { BLOCK_SHAPE_BOUNDS, KERNEL_BLOCK_SHAPE_KINDS, planCrackStage, TILE_BY_BLOCK_NAME } from '@nerima-games/mc-render'
import {
  createInteractionRenderer,
  type InteractionFrameInputEncoded,
  type InteractionRenderer,
  type InteractionRendererError,
} from '@nerima-games/mc-render/browser'
import { miningProgressFraction, type MiningProgressState } from '@nerima-games/mx-gameplay'
import { Option, Result } from 'effect'
import * as THREE from 'three'

type HeldItem = NonNullable<InteractionFrameInputEncoded['heldItem']>
type TargetShape = NonNullable<InteractionFrameInputEncoded['target']>['shape']

export type InteractionTarget = Readonly<{
  position: BlockPosition
  block: BlockId
  /** Completed share of the mining of this very block, 0 when none is in progress. */
  miningFraction: number
}>

export type InteractionView = Readonly<{
  heldItem: ItemType | undefined
  target: InteractionTarget | undefined
}>

export type HostInteractionRenderer = Pick<InteractionRenderer, 'cameraObject' | 'sceneObject' | 'dispose'> & Readonly<{
  /** Draws the view and returns the crack stage on the target, 0 when it has no crack. */
  update: (view: InteractionView) => Result.Result<number, InteractionRendererError>
}>

const HAND_RENDER_ORDER = 1_000
const WEAPON = /^(?:arrow|bow|.+_sword)$/u
const TOOL_WITHOUT_MINING_RULES = /^(?:fishing_rod|flint_and_steel|shears|.+_hoe)$/u
const POTION = /potion|_bottle$/u
const FLUIDS: ReadonlySet<BlockId> = new Set([
  Option.getOrThrow(blockIdOf('water')),
  Option.getOrThrow(blockIdOf('lava')),
])

export const heldItemOf = (item: ItemType): HeldItem => {
  if (isBlockType(item)) {
    const { bottom, side, top } = TILE_BY_BLOCK_NAME[item]
    return { kind: 'block', faceTileIndices: { bottom, side, top } }
  }
  if (foodComponentOf(item) !== undefined) return { kind: 'temporary-non-block', category: 'food' }
  if (WEAPON.test(item)) return { kind: 'temporary-non-block', category: 'weapon' }
  if (itemToolComponentOf(item) !== undefined || TOOL_WITHOUT_MINING_RULES.test(item)) {
    return { kind: 'temporary-non-block', category: 'tool' }
  }
  return { kind: 'temporary-non-block', category: POTION.test(item) ? 'potion' : 'utility' }
}

/** What the hand shows, as the canvas reports it to the page. */
export const handKindOf = (item: ItemType | undefined): string => {
  if (item === undefined) return 'arm'
  const held = heldItemOf(item)
  return held.kind === 'block' ? 'block' : held.category
}

const targetShapeOf = (block: BlockId): TargetShape => {
  const kind = KERNEL_BLOCK_SHAPE_KINDS.get(block)
  if (kind === undefined) return { boxes: [{ min: { x: 0, y: 0, z: 0 }, max: { x: 1, y: 1, z: 1 } }] }
  const { minX, minY, minZ, maxX, maxY, maxZ } = BLOCK_SHAPE_BOUNDS[kind]
  return { boxes: [{ min: { x: minX, y: minY, z: minZ }, max: { x: maxX, y: maxY, z: maxZ } }] }
}

/** A fluid fills the aim of a swimming player, so it gets no outline. */
export const interactionTargetOf = (
  position: BlockPosition,
  block: BlockId,
  mining: MiningProgressState | null,
): InteractionTarget | undefined => FLUIDS.has(block)
  ? undefined
  : {
      position,
      block,
      miningFraction: mining !== null && mining.blockKey === blockPositionKeyOf(position) ? miningProgressFraction(mining) : 0,
    }

const frameOf = ({ heldItem, target }: InteractionView): InteractionFrameInputEncoded => ({
  action: 'idle',
  actionProgress: 0,
  damageDirection: { x: 0, y: 0 },
  damageIntensity: 0,
  gaitPhaseRadians: 0,
  miningProgress: target?.miningFraction ?? 0,
  movementIntensity: 0,
  reducedMotion: false,
  ...(heldItem === undefined ? {} : { heldItem: heldItemOf(heldItem) }),
  ...(target === undefined
    ? {}
    : { target: { position: { x: target.position.x, y: target.position.y, z: target.position.z }, shape: targetShapeOf(target.block) } }),
})

export const createHostInteractionRenderer = (terrainAtlas: THREE.Texture): HostInteractionRenderer => {
  // three.js encodes a basic material's output, while the chunk shader writes the atlas as it is.
  const heldItemAtlas = terrainAtlas.clone()
  heldItemAtlas.colorSpace = THREE.SRGBColorSpace
  heldItemAtlas.needsUpdate = true
  const renderer = createInteractionRenderer<
    THREE.Texture,
    THREE.BufferGeometry,
    THREE.MeshBasicMaterial,
    THREE.LineBasicMaterial,
    THREE.PointsMaterial
  >(THREE, { heldItem: heldItemAtlas })
  // mc-render depth-tests the hand, so a wall closer than the hand would cut it off.
  if (renderer.cameraObject instanceof THREE.Object3D) {
    renderer.cameraObject.children[0]?.traverse((object) => {
      if (!(object instanceof THREE.Mesh) || !(object.material instanceof THREE.MeshBasicMaterial)) return
      object.material.depthTest = false
      object.material.depthWrite = false
      object.material.transparent = true
      object.renderOrder = HAND_RENDER_ORDER
    })
  }
  let drawnKey: string | undefined

  return {
    cameraObject: renderer.cameraObject,
    sceneObject: renderer.sceneObject,
    // mc-render rebuilds the outline and the cracks on every update, so an unchanged view is skipped.
    update: (view) => Result.flatMap(planCrackStage(view.target?.miningFraction ?? 0), ({ stage }) => {
      const { heldItem, target } = view
      const key = [heldItem, target?.block, target?.position.x, target?.position.y, target?.position.z, stage].join('|')
      if (key === drawnKey) return Result.succeed(stage)
      return Result.map(renderer.update(frameOf(view)), () => {
        drawnKey = key
        return stage
      })
    }),
    dispose: () => {
      renderer.dispose()
      heldItemAtlas.dispose()
    },
  }
}

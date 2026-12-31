import { expect, type Page } from '@playwright/test'
import { BlockId, blockTypeOfId, type BlockStateValues, type BlockType } from '@nerima-games/mc-kernel'
import type { TotalExperience } from '@nerima-games/mc-sim'
import { initialBehaviourOfKind } from '@nerima-games/mx-gameplay'
import { Result } from 'effect'

import type { SessionState } from '../../../apps/web/session-persistence'
import { savedWorld, type CatalogSave, type Scene, type SlotSpec } from '../../../test/fixtures/catalog-save'
import { readFixture } from '../../helpers/open-fixture'
import { openScene } from './save-fixture'

const BASE = 'F01'

/**
 * A scene built high above the terrain in chunk (0, 0), so that only sky is behind it.
 * Blocks are `[x, y, z, blockId]` with x and z inside that chunk.
 */
export type CatalogScene = {
  readonly blocks: ReadonlyArray<readonly [number, number, number, number, (BlockStateValues | undefined)?]>
  readonly feetPosition: { readonly x: number; readonly y: number; readonly z: number }
  readonly ticks: number
  readonly enchantmentSeed?: number
  readonly totalExperience?: TotalExperience
  readonly vitals?: Partial<Pick<SessionState['vitals'], 'healthPoints' | 'hungerPoints' | 'saturation'>>
  readonly statusEffects?: SessionState['statusEffects']
  readonly equipment?: Scene['equipment']
  readonly difficulty?: Scene['difficulty']
  readonly mode?: Scene['mode']
  /** Everything alive in the overworld when the world opens. */
  readonly mobs?: ReadonlyArray<SceneMob>
}

export type SceneMob = {
  readonly id: string
  readonly kind: string
  readonly feetPosition: { readonly x: number; readonly y: number; readonly z: number }
  readonly healthPoints: number
}

const blockOf = (id: number): BlockType => {
  const block = Result.getOrThrow(blockTypeOfId(BlockId(id)))
  if (block === undefined) throw new Error(`catalog scene: no block has id ${String(id)}`)
  return block
}

const sceneOf = (slots: ReadonlyArray<SlotSpec | undefined>, sky: CatalogScene | undefined): Scene => {
  // Stated in full so that nothing the base world holds leaks into a case.
  const workstations = { enchantmentSeed: sky?.enchantmentSeed ?? 1, customNames: {}, enchantedItems: {}, respawn: null }
  if (sky === undefined) return { slots, state: { workstations } }
  const base = readFixture(BASE)
  const { state } = savedWorld(base.records, base.sessionId)
  return {
    slots,
    ...(sky.equipment === undefined ? {} : { equipment: sky.equipment }),
    ...(sky.difficulty === undefined ? {} : { difficulty: sky.difficulty }),
    ...(sky.mode === undefined ? {} : { mode: sky.mode }),
    blocks: sky.blocks.map(([x, y, z, id, state]) => ({ dimension: 'overworld', at: { x, y, z }, block: blockOf(id), ...(state === undefined ? {} : { state }) })),
    state: {
      workstations,
      // Diagonal, so that the click which locks the pointer hits none of the blocks a scene places along the axes.
      player: { feetPosition: sky.feetPosition, yawRadians: Math.PI / 4, pitchRadians: 0 },
      time: { ...state.time, ticks: sky.ticks },
      vitals: {
        ...state.vitals,
        ...sky.vitals,
        ...(sky.totalExperience === undefined ? {} : { totalExperience: sky.totalExperience }),
      },
      ...(sky.statusEffects === undefined ? {} : { statusEffects: sky.statusEffects }),
      ...(sky.mobs === undefined ? {} : {
        entities: {
          ...state.entities,
          overworld: {
            ...state.entities.overworld,
            entities: sky.mobs.map((mob) => ({ ...mob, behaviour: initialBehaviourOfKind(mob.kind as Parameters<typeof initialBehaviourOfKind>[0]) })),
          },
        } as unknown as SessionState['entities'],
      }),
    },
  }
}

/** Waits until the session on screen is running and its world is visible. */
export const waitForWorld = async (page: Page): Promise<void> => {
  await page.waitForFunction(() =>
    document.body.getAttribute('data-mc-compose-route') === 'session'
    && Number(document.body.getAttribute('data-frames')) > 0)
  // Frames are counted while the loading screen still covers the world.
  await expect(page.locator('[data-mx-ui="S04"]:visible')).toHaveCount(0, { timeout: 60_000 })
}

/** Opens a world holding `slots`, built as `sky` when given, and waits until it is on screen. */
export const openSave = async (
  page: Page,
  slots: ReadonlyArray<SlotSpec | undefined>,
  sky?: CatalogScene,
): Promise<CatalogSave['refused']> => {
  const refused = await openScene(page, BASE, sceneOf(slots, sky))
  await waitForWorld(page)
  return refused
}

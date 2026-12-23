import {
  blockTypeOfId,
  getDisplayName,
  type BlockId,
  type HarvestToolCategory,
  type HarvestTier,
  type ItemType,
} from '@nerima-games/mc-kernel'
import { maturitySecsFor, type CropState } from '@nerima-games/mc-sim'
import { miningDurationSecsForBlock, miningView } from '@nerima-games/mx-gameplay'
import { ScreenIdentifierSchema, UiMessageTextSchema, type createDebugOverlayView } from '@nerima-games/mx-ui'
import { Result, Schema } from 'effect'

export type DebugTarget = NonNullable<Parameters<ReturnType<typeof createDebugOverlayView>['renderTarget']>[0]>

export type DebugTargetObservation = Readonly<{
  language: 'en' | 'ja'
  position: Readonly<{ x: number; y: number; z: number }>
  block: BlockId
  heldItem: ItemType | null
  efficiencyLevel: Parameters<typeof miningDurationSecsForBlock>[2]
  /** Completed share of the mining of this very block, when one is in progress. */
  miningFraction: number | undefined
  comparatorMode: 'compare' | 'subtract'
  crop: CropState | undefined
  endFrame: Readonly<{ facing: string | undefined; filledInRoom: number | undefined }>
}>

const ROOM_FRAME_COUNT = 12
const CROP_STAGES = 7
const MINING_STAGES = 10

const TOOL_NAMES: Readonly<Record<Exclude<HarvestToolCategory, 'none'>, Readonly<{ en: string; ja: string }>>> = {
  pickaxe: { en: 'pickaxe', ja: 'ツルハシ' },
  axe: { en: 'axe', ja: '斧' },
  shovel: { en: 'shovel', ja: 'シャベル' },
  hoe: { en: 'hoe', ja: 'クワ' },
  shears: { en: 'shears', ja: 'ハサミ' },
  sword: { en: 'sword', ja: '剣' },
}

const TIER_NAMES: Readonly<Record<Exclude<HarvestTier, 'none'>, Readonly<{ en: string; ja: string }>>> = {
  wooden: { en: 'wooden', ja: '木' },
  stone: { en: 'stone', ja: '石' },
  iron: { en: 'iron', ja: '鉄' },
  diamond: { en: 'diamond', ja: 'ダイヤモンド' },
  netherite: { en: 'netherite', ja: 'ネザライト' },
}

const miningLines = (observation: DebugTargetObservation): readonly string[] => {
  const ja = observation.language === 'ja'
  const durationSecs = miningDurationSecsForBlock(observation.block, observation.heldItem, observation.efficiencyLevel)
  if (!Number.isFinite(durationSecs)) return [ja ? '壊せない' : 'Unbreakable']
  const view = miningView({
    blockId: observation.block,
    blockPosition: observation.position,
    elapsedSecs: 0,
    requiredSecs: durationSecs,
    completed: false,
  } as unknown as Parameters<typeof miningView>[0], observation.heldItem)
  const stage = observation.miningFraction === undefined
    ? ''
    : `${ja ? '採掘' : 'Mining'} ${String(Math.floor(observation.miningFraction * MINING_STAGES))}/${String(MINING_STAGES)} · `
  const time = `${stage}${ja ? '掘る時間' : 'Break time'} ${durationSecs.toFixed(1)}s`
  if (view === null) return [time]
  if (view.canHarvest) return [time, ja ? '落ちる: はい' : 'Drops: yes']
  const { category, minTier } = view.requirement
  if (category === 'none' || minTier === 'none') return [time, ja ? '落ちる: いいえ' : 'Drops: no']
  const tool = TOOL_NAMES[category][observation.language]
  const tier = TIER_NAMES[minTier][observation.language]
  return [time, ja ? `落ちる: いいえ（${tier}の${tool}以上が必要）` : `Drops: no (needs ${tier} ${tool} or better)`]
}

const stateLines = (observation: DebugTargetObservation, type: string): readonly string[] => {
  const ja = observation.language === 'ja'
  if (type === 'repeater') return [ja ? '遅延: 1 tick' : 'delay: 1 tick']
  if (type === 'comparator') {
    const mode = observation.comparatorMode === 'subtract' ? (ja ? '減算' : 'subtract') : (ja ? '比較' : 'compare')
    return [`${ja ? 'モード' : 'mode'}: ${mode}`]
  }
  const { crop } = observation
  if (crop !== undefined) {
    const stage = Math.min(CROP_STAGES, Math.floor((crop.growthSecs / maturitySecsFor(crop.crop)) * CROP_STAGES))
    return [`${ja ? '成長' : 'growth'} ${String(stage)} / ${String(CROP_STAGES)}`]
  }
  if (type === 'wheat_crop') return [ja ? '成長: 記録なし' : 'growth: not recorded']
  if (type === 'end_portal_frame' || type === 'end_portal_frame_filled') {
    const eye = type === 'end_portal_frame_filled'
    const { facing, filledInRoom } = observation.endFrame
    return [
      `${ja ? 'アイ' : 'eye'}: ${eye ? (ja ? 'あり' : 'yes') : (ja ? 'なし' : 'no')}${facing === undefined ? '' : `  facing: ${facing}`}`,
      ...(filledInRoom === undefined ? [] : [`${ja ? 'この部屋の枠' : 'frames in this room'} ${String(filledInRoom)} / ${String(ROOM_FRAME_COUNT)}`]),
    ]
  }
  return []
}

export const debugTarget = (observation: DebugTargetObservation): DebugTarget | undefined => {
  const type = Result.getOrUndefined(blockTypeOfId(observation.block))
  if (type === undefined) return undefined
  const name = Result.getOrUndefined(getDisplayName({ kind: 'block', id: type, language: observation.language }))
  const text = Schema.decodeUnknownSync(UiMessageTextSchema)
  const { x, y, z } = observation.position
  return {
    name: text(name ?? type),
    id: Schema.decodeUnknownSync(ScreenIdentifierSchema)(type),
    details: [
      `${String(Math.floor(x))} ${String(Math.floor(y))} ${String(Math.floor(z))}`,
      ...miningLines(observation),
      ...stateLines(observation, type),
    ].map((line) => text(line)),
  }
}

import { blockTypeOfId, getDisplayName, MonotonicTimeSecs, type ItemType } from '@nerima-games/mc-kernel'
import { miningProgressFraction, miningView, type MiningProgressState } from '@nerima-games/mx-gameplay'
import { advanceTimedCrosshair, createCrosshairFeedbackView, initialTimedCrosshairState, ScreenNumberSchema, UiMessageTextSchema, type CrosshairFeedback, type DomElement, type DomElementFactory, type UiLanguage } from '@nerima-games/mx-ui'
import { Result, Schema } from 'effect'
import { damageDirection } from './tick/hit-feedback'

type Candidate = Readonly<{ feedback: CrosshairFeedback; startedAt: number }>
type MiningObservation = Readonly<{
  key: string
  blockType: string
  wrongTool: Extract<CrosshairFeedback, { kind: 'wrongTool' }> | undefined
  longMining: Extract<CrosshairFeedback, { kind: 'longMining' }> | undefined
  relabel: (language: UiLanguage) => MiningObservation | undefined
}>

export const miningFeedbackOf = (progress: MiningProgressState | null, item: ItemType | null, language: UiLanguage): MiningObservation | undefined => {
  const mining = miningView(progress, item)
  if (progress === null || mining === null) return undefined
  const blockType = Result.getOrThrow(blockTypeOfId(progress.blockId))
  if (blockType === undefined) throw new Error(`Unknown mining block: ${String(progress.blockId)}`)
  const text = Schema.decodeUnknownSync(UiMessageTextSchema)
  const name = Result.getOrUndefined(getDisplayName({ kind: 'block', id: blockType, language })) ?? blockType
  const toolId = `${mining.requirement.minTier}_${mining.requirement.category}`
  const tool = Result.getOrUndefined(getDisplayName({ kind: 'item', id: toolId, language })) ?? toolId
  return {
    key: progress.blockKey,
    blockType,
    wrongTool: mining.canHarvest ? undefined : { kind: 'wrongTool', mining, toolName: text(tool) },
    longMining: progress.requiredSecs >= 2 && mining.remainingSecs !== null && mining.remainingSecs > 0
      ? { kind: 'longMining', mining, blockName: text(name), progress: Schema.decodeUnknownSync(ScreenNumberSchema)(miningProgressFraction(progress)) }
      : undefined,
    relabel: (nextLanguage) => miningFeedbackOf(progress, item, nextLanguage),
  }
}

const priority = (feedback: CrosshairFeedback): number => {
  switch (feedback.kind) {
    case 'damageDirection': return 0
    case 'shield':
    case 'shieldDisabled': return 1
    case 'bow': return 2
    case 'fishing': return 3
    case 'wrongTool': return 4
    case 'longMining': return 5
    case 'lure':
    case 'love':
    case 'cooldown':
    case 'baby':
    case 'shear': return 6
    case 'riding': return 7
    case 'hungerNoSprint': return 8
    case 'absorption': return 9
  }
}

type DamageDirection = Extract<CrosshairFeedback, { kind: 'damageDirection' }>['direction']

export const createCrosshairFeedbackRuntime = (deps: {
  readonly document: DomElementFactory
  readonly parent: DomElement
  readonly language: () => UiLanguage
  readonly pose?: () => Readonly<{ feetPosition: Readonly<{ x: number; z: number }>; yawRadians: number }>
}) => {
  const view = createCrosshairFeedbackView(deps.document, deps.parent)
  let now = 0
  let hurt: { feedback: Extract<CrosshairFeedback, { kind: 'damageDirection' }>; remainingSecs: number; startedAt: number; source?: Readonly<{ x: number; z: number }> } | undefined
  let starts = new Map<CrosshairFeedback['kind'], number>()
  let riding = initialTimedCrosshairState()
  let hunger = initialTimedCrosshairState()
  let wrongTool = initialTimedCrosshairState()
  let ridingStartedAt = 0
  let hungerStartedAt = 0
  let wrongToolStartedAt = 0
  let miningStartedAt = 0
  let previousMiningKey: string | undefined
  let currentMining: MiningObservation | undefined
  let wrongToolSource: MiningObservation | undefined
  let shown: CrosshairFeedback | undefined
  return {
    playerHurt: (direction: DamageDirection, source?: Readonly<{ x: number; z: number }>): void => { hurt = { feedback: { kind: 'damageDirection', direction }, remainingSecs: 0.6, startedAt: now, ...(source === undefined ? {} : { source }) } },
    playerFell: (amount: number): void => { hurt = { feedback: { kind: 'damageDirection', direction: 'front', fallDamage: Schema.decodeUnknownSync(ScreenNumberSchema)(amount) }, remainingSecs: 0.6, startedAt: now } },
    damageDirection: (): DamageDirection | null => hurt?.feedback.fallDamage === undefined ? hurt?.feedback.direction ?? null : null,
    frame: (deltaSecs: number, observations: readonly CrosshairFeedback[] = [], mining?: MiningObservation): void => {
      if (hurt?.source !== undefined && deps.pose !== undefined) {
        hurt = { ...hurt, feedback: { ...hurt.feedback, direction: damageDirection(deps.pose(), hurt.source) } }
      }
      const nextStarts = new Map<CrosshairFeedback['kind'], number>()
      const candidates: Candidate[] = []
      for (const feedback of observations) {
        const startedAt = starts.get(feedback.kind) ?? now
        nextStarts.set(feedback.kind, startedAt)
        if (feedback.kind === 'riding') {
          const event = starts.has(feedback.kind) ? undefined : { feedback }
          riding = advanceTimedCrosshair(riding, MonotonicTimeSecs(now), event)
          if (event !== undefined) ridingStartedAt = now
          if (riding.active !== undefined) riding = { ...riding, active: { ...riding.active, feedback } }
        } else if (feedback.kind === 'hungerNoSprint') {
          const event = starts.has(feedback.kind) ? undefined : { feedback }
          hunger = advanceTimedCrosshair(hunger, MonotonicTimeSecs(now), event)
          if (event !== undefined) hungerStartedAt = now
        } else {
          candidates.push({ feedback, startedAt })
        }
      }
      riding = nextStarts.has('riding') ? advanceTimedCrosshair(riding, MonotonicTimeSecs(now)) : initialTimedCrosshairState()
      hunger = advanceTimedCrosshair(hunger, MonotonicTimeSecs(now))
      if (riding.active !== undefined) candidates.push({ feedback: riding.active.feedback, startedAt: ridingStartedAt })
      if (hunger.active !== undefined) candidates.push({ feedback: hunger.active.feedback, startedAt: hungerStartedAt })
      if (mining !== undefined && mining.key !== previousMiningKey) {
        miningStartedAt = now
        if (mining.wrongTool !== undefined) {
          const lastByBlock = wrongTool.lastWrongToolByBlock
          wrongTool = advanceTimedCrosshair(wrongTool, MonotonicTimeSecs(now), { feedback: mining.wrongTool, blockType: mining.blockType })
          if (wrongTool.lastWrongToolByBlock !== lastByBlock) {
            wrongToolStartedAt = now
            wrongToolSource = mining
          }
        }
      }
      wrongTool = advanceTimedCrosshair(wrongTool, MonotonicTimeSecs(now))
      const relabelledWrongTool = wrongToolSource?.relabel(deps.language())?.wrongTool
      if (wrongTool.active !== undefined && relabelledWrongTool !== undefined) {
        wrongTool = { ...wrongTool, active: { ...wrongTool.active, feedback: relabelledWrongTool } }
      }
      if (wrongTool.active !== undefined) candidates.push({ feedback: wrongTool.active.feedback, startedAt: wrongToolStartedAt })
      if (mining?.longMining !== undefined) candidates.push({ feedback: mining.longMining, startedAt: miningStartedAt })
      previousMiningKey = mining?.key
      currentMining = mining
      starts = nextStarts
      const damage: Candidate[] = hurt === undefined ? [] : [{
        feedback: hurt.feedback,
        startedAt: hurt.startedAt,
      }]
      shown = selectCrosshairFeedback([...candidates, ...damage])
      view.render(shown, deps.language())
      if (hurt !== undefined) {
        const remainingSecs = hurt.remainingSecs - deltaSecs
        hurt = remainingSecs > 0 ? { ...hurt, remainingSecs } : undefined
      }
      now += deltaSecs
    },
    relabel: (ridingKey?: Extract<CrosshairFeedback, { kind: 'riding' }>['key']): void => {
      if (shown?.kind === 'riding' && ridingKey !== undefined) shown = { ...shown, key: ridingKey }
      if (shown?.kind === 'wrongTool') shown = wrongToolSource?.relabel(deps.language())?.wrongTool
      if (shown?.kind === 'longMining') shown = currentMining?.relabel(deps.language())?.longMining
      view.render(shown, deps.language())
    },
    dispose: (): void => { view.destroy() },
  }
}

export const selectCrosshairFeedback = (candidates: readonly Candidate[]): CrosshairFeedback | undefined => {
  let selected: Candidate | undefined
  for (const candidate of candidates) {
    if (selected === undefined || candidate.startedAt > selected.startedAt
      || (candidate.startedAt === selected.startedAt && priority(candidate.feedback) < priority(selected.feedback))) {
      selected = candidate
    }
  }
  return selected?.feedback
}

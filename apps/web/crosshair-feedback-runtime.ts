import { MonotonicTimeSecs } from '@nerima-games/mc-kernel'
import { advanceTimedCrosshair, createCrosshairFeedbackView, initialTimedCrosshairState, type CrosshairFeedback, type DomElement, type DomElementFactory, type UiLanguage } from '@nerima-games/mx-ui'

type Candidate = Readonly<{ feedback: CrosshairFeedback; startedAt: number }>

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
}) => {
  const view = createCrosshairFeedbackView(deps.document, deps.parent)
  let now = 0
  let hurt: { direction: DamageDirection; remainingSecs: number; startedAt: number } | undefined
  let starts = new Map<CrosshairFeedback['kind'], number>()
  let riding = initialTimedCrosshairState()
  let hunger = initialTimedCrosshairState()
  let ridingStartedAt = 0
  let hungerStartedAt = 0
  let shown: CrosshairFeedback | undefined
  return {
    playerHurt: (direction: DamageDirection): void => { hurt = { direction, remainingSecs: 0.6, startedAt: now } },
    damageDirection: (): DamageDirection | null => hurt?.direction ?? null,
    frame: (deltaSecs: number, observations: readonly CrosshairFeedback[] = []): void => {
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
      riding = advanceTimedCrosshair(riding, MonotonicTimeSecs(now))
      hunger = advanceTimedCrosshair(hunger, MonotonicTimeSecs(now))
      if (riding.active !== undefined) candidates.push({ feedback: riding.active.feedback, startedAt: ridingStartedAt })
      if (hunger.active !== undefined) candidates.push({ feedback: hunger.active.feedback, startedAt: hungerStartedAt })
      starts = nextStarts
      const damage: Candidate[] = hurt === undefined ? [] : [{
        feedback: { kind: 'damageDirection', direction: hurt.direction },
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

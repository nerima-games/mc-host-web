import type { CrosshairFeedback } from '@nerima-games/mx-ui'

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
    case 'hungerNoSprint':
    case 'absorption': return 8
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

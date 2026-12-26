import type { OnboardingGuideAction } from '@nerima-games/mx-ui'
import { namespacedKey } from './storage-namespace'

export const ONBOARDING_COMPLETED_KEY: string = namespacedKey('onboarding-completed')

type ProgressInput = {
  readonly elapsedSecs: number
  readonly lookDegrees: number
  readonly movedBlocks: number
  readonly miningSecs: number
  readonly inventoryOpened: boolean
  readonly resumed: boolean
}

export type OnboardingProgress = {
  readonly done: Readonly<Record<OnboardingGuideAction, boolean>>
  readonly lookDegrees: number
  readonly movedBlocks: number
  readonly miningSecs: number
  readonly completedAt: number | undefined
  readonly overdue: boolean
  readonly collapsed: boolean
}

export const initialOnboarding = (): OnboardingProgress => ({
  done: { look: false, move: false, mine: false, inventory: false, pause: false },
  lookDegrees: 0,
  movedBlocks: 0,
  miningSecs: 0,
  completedAt: undefined,
  overdue: false,
  collapsed: false,
})

export const advanceOnboarding = (state: OnboardingProgress, input: ProgressInput): OnboardingProgress => {
  const lookDegrees = state.lookDegrees + input.lookDegrees
  const movedBlocks = state.movedBlocks + input.movedBlocks
  const miningSecs = input.miningSecs === 0 ? 0 : state.miningSecs + input.miningSecs
  const done = {
    look: state.done.look || lookDegrees >= 90,
    move: state.done.move || movedBlocks >= 3,
    mine: state.done.mine || miningSecs >= 0.5,
    inventory: state.done.inventory || input.inventoryOpened,
    pause: state.done.pause || input.resumed,
  }
  const complete = Object.values(done).every(Boolean)
  const completedAt = state.completedAt ?? (complete ? input.elapsedSecs : undefined)
  return {
    done,
    lookDegrees,
    movedBlocks,
    miningSecs,
    completedAt,
    overdue: !complete && input.elapsedSecs >= 180,
    collapsed: completedAt !== undefined && input.elapsedSecs - completedAt >= 1.5,
  }
}


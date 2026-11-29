import { Result } from 'effect'
import type { initialPlayerSettingsWrites } from '../settings'
import { installPlayerOnboarding, onboardingFailureMessage, playerControlHints, type OnboardingPersistenceFailure } from '../title-menu'

export const installHostOnboarding = (
  sessionOnboarding: HTMLElement,
  getBindings: () => ReturnType<typeof initialPlayerSettingsWrites>['applied']['bindings'],
): ReturnType<typeof installPlayerOnboarding> => {
  const onboardingParent = document.createElement('div')
  const onboardingStatus = document.createElement('p')
  onboardingStatus.setAttribute('role', 'status')
  sessionOnboarding.append(onboardingParent, onboardingStatus)
  const reportOnboardingFailure = (failure: OnboardingPersistenceFailure): void => {
    onboardingStatus.textContent = onboardingFailureMessage(failure)
    console.error('[mc-compose] controls persistence failed', failure)
  }
  const onboarding = installPlayerOnboarding({
    document,
    parent: onboardingParent,
    getStorage: () => window.localStorage,
    getQuickControls: () => playerControlHints(getBindings()).quickControls,
    getAllControls: () => playerControlHints(getBindings()).allControls,
    onFailure: reportOnboardingFailure,
  })
  if (Result.isFailure(onboarding)) {
    reportOnboardingFailure(onboarding.failure)
  } else {
    const controlsButton = document.createElement('button')
    controlsButton.setAttribute('type', 'button')
    controlsButton.setAttribute('data-session-action', 'show-controls')
    controlsButton.textContent = 'Controls'
    controlsButton.addEventListener('click', () => onboarding.success.showControls())
    sessionOnboarding.appendChild(controlsButton)
  }
  return onboarding
}

export const renderHostOnboarding = (onboarding: ReturnType<typeof installPlayerOnboarding>): void => {
  if (Result.isSuccess(onboarding)) onboarding.success.render()
}

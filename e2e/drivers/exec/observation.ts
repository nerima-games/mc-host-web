import type { Page } from '@playwright/test'
import type { AutopilotObservation } from '@nerima-games/mx-gameplay'

import { decodeAutopilotObservation } from '../../../apps/web/autopilot-observation-wire'
import { observe } from '../observe'

export const autopilotObservation = async (page: Page): Promise<AutopilotObservation> =>
  decodeAutopilotObservation(await observe<unknown>(page, 'gameplay.autopilotObservation'))

export const countOf = (observation: AutopilotObservation, item: string): number =>
  observation.storage.inventory.slots.reduce((sum, slot) => sum + (slot?.item === item ? slot.count : 0), 0)

export const totalItems = (observation: AutopilotObservation): number =>
  observation.storage.inventory.slots.reduce((sum, slot) => sum + (slot?.count ?? 0), 0)

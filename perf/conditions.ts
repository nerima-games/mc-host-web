import type { Direction } from './readiness'
import type { Page } from '@playwright/test'
import type { PerfConditions } from './contract'

export type PerfAdapter = {
  readonly fixedPose?: (page: Page) => Promise<void>
  readonly freezeAdaptive?: (page: Page) => Promise<void>
  readonly teleport?: (page: Page, direction: Direction, distance: number) => Promise<void>
  readonly realInput?: (page: Page) => Promise<void>
}

export const prepareConditions = async (page: Page, adapter: PerfAdapter): Promise<PerfConditions> => {
  let fixedPose: PerfConditions['fixedPose'] = 'unset'
  let freezeAdaptive: PerfConditions['freezeAdaptive'] = 'unset'
  if (adapter.fixedPose) {
    await adapter.fixedPose(page)
    fixedPose = 'set'
  }
  if (adapter.freezeAdaptive) {
    await adapter.freezeAdaptive(page)
    freezeAdaptive = 'set'
  }
  return {
    fixedPose,
    freezeAdaptive,
    realInput: 'unset',
    teleport: 'unset',
  }
}

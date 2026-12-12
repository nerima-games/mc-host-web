import type { Page } from '@playwright/test'
import type { PerfConditions } from './contract'
import type { Direction } from './readiness'

export type PerfAdapter = {
  readonly fixedPose?: (page: Page) => Promise<void>
  readonly freezeAdaptive?: (page: Page) => Promise<void>
  readonly teleport?: (page: Page, direction: Direction, distance: number) => Promise<void>
  readonly realInput?: (page: Page) => Promise<void>
}

export const prepareConditions = async (page: Page, adapter: PerfAdapter): Promise<PerfConditions> => {
  if (adapter.fixedPose !== undefined) await adapter.fixedPose(page)
  if (adapter.freezeAdaptive !== undefined) await adapter.freezeAdaptive(page)
  return {
    fixedPose: adapter.fixedPose === undefined ? 'unset' : 'set',
    freezeAdaptive: adapter.freezeAdaptive === undefined ? 'unset' : 'set',
    teleport: adapter.teleport === undefined ? 'unset' : 'set',
    realInput: adapter.realInput === undefined ? 'unset' : 'set',
  }
}

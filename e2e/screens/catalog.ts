import type { Page } from '@playwright/test'

import { LANE_A } from './catalog/lane-a'
import { LANE_B } from './catalog/lane-b'
import { LANE_C } from './catalog/lane-c'
import { LANE_D } from './catalog/lane-d'

export type ScreenEntry = {
  readonly screen: `S${string}`
  readonly state: string
  readonly title: string
  readonly board: { readonly png: string; readonly tweaks: Readonly<Record<string, string | boolean>> }
  readonly spec: string
  readonly how: string
  readonly world: 'hidden' | 'shown'
  readonly touch?: true
  /** CSS selector for the element to capture. Set it when the screen does not carry both data-screen attributes. */
  readonly root?: string
  readonly arrange: (page: Page) => Promise<void>
}

export const SCREEN_CATALOG_COMPLETE = false

export const SCREEN_CATALOG: readonly ScreenEntry[] = [...LANE_A, ...LANE_B, ...LANE_C, ...LANE_D]

import type { Page, TestInfo } from '@playwright/test'

export function installWebGlCounter(page: Page): Promise<void>
export function frameAt(page: Page, side: 'start' | 'end'): Promise<number>
export function saveGlTrial(testInfo: TestInfo, result: unknown, page: Page): Promise<void>

import type { Page, TestInfo } from '@playwright/test'

export function startCpuWindow(page: Page): Promise<void>
export function frameAt(page: Page, side: 'start' | 'end'): Promise<number>
export function finishCpuWindow(): Promise<unknown>
export function saveCpuTrial(testInfo: TestInfo, result: unknown): Promise<void>

import type { Page } from '@playwright/test'

import { ensurePointerLock } from '../../../drivers/navigate'
import { waitForWorld } from '../sky-scene'

export const prepareInventoryInput = async (page: Page): Promise<void> => {
  await waitForWorld(page)
  await ensurePointerLock(page)
}

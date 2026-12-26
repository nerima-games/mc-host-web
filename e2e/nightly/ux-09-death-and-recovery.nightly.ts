import { expect, test } from '@playwright/test'
import { lockPointer } from '../drivers/input'
import { feet, walkTo } from '../drivers/navigate'
import { observe, pose } from '../drivers/observe'
import { openFixture } from '../helpers/open-fixture'

test('fall death shows its cause and coordinates and the player recovers their items', { tag: ['@ux:9', '@measured'] }, async ({ page }, testInfo) => {
  let recovered = '落下から回収までの区間で未達'
  try {
    await openFixture(page, 'F15')
    await lockPointer(page)
    const state = await observe<{ mode: string; dimension: string; dead: boolean }>(page, 'gameplay.snapshot')
    expect(state.mode).toBe('survival')
    expect(state.dimension).toBe('overworld')
    expect(state.dead).toBe(false)
    const cobblestone = async (): Promise<number> => (await observe<{ inventory: { slots: Array<{ item: string; count: number } | null> } }>(page, 'gameplay.snapshot'))
      .inventory.slots.reduce((sum, slot) => sum + (slot?.item === 'cobblestone' ? slot.count : 0), 0)
    const carried = await cobblestone()
    expect(carried, 'the fixture gives the player something to drop').toBeGreaterThan(0)

    const isDead = async (): Promise<boolean> => (await observe<{ dead: boolean }>(page, 'gameplay.snapshot')).dead
    const start = await feet(page)
    await walkTo(page, { ...start, z: start.z - 3 }, { timeoutMs: 60_000, until: async () => (await feet(page)).y < start.y - 1 })
    await expect.poll(isDead, { message: 'the fall must kill the player', timeout: 30_000 }).toBe(true)
    const diedAt = Date.now()
    const cause = page.locator('#hud-root [data-mx-ui="death-cause"]')
    await expect(cause).toBeVisible()
    await expect(cause).toHaveText('高いところから落ちました（30ブロック）')
    await expect(page.locator('#hud-root [data-mx-ui="death-coordinates"]')).toBeVisible()
    await page.getByRole('button', { name: 'リスポーン' }).click()
    await expect.poll(isDead, { message: 'the player must respawn' }).toBe(false)
    expect(await cobblestone(), 'items stay where the player died').toBe(0)

    await lockPointer(page)
    const marker = page.locator('[data-mx-ui="death-marker"]')
    await expect(marker).toHaveAttribute('aria-label', /^倒れた場所 \d+m$/)
    const recoveryDeadline = diedAt + 300_000
    while (await cobblestone() < carried && Date.now() < recoveryDeadline) {
      // The marker goes away as soon as the last drop is picked up.
      const rotation = await marker.evaluateAll((elements) => elements[0]?.querySelector<HTMLElement>('[style*="rotate("]')?.style.transform ?? null)
      const bearing = rotation === null ? null : /rotate\((-?[\d.e-]+)rad\)/.exec(rotation)
      if (bearing === null) {
        await page.waitForTimeout(100)
        continue
      }
      const heading = (await pose(page)).yawRadians - Number(bearing[1])
      const here = await feet(page)
      await walkTo(page, { x: here.x - 2 * Math.sin(heading), y: here.y, z: here.z - 2 * Math.cos(heading) }, { timeoutMs: 400 })
    }
    expect(await cobblestone(), 'items recovered within 300 seconds of dying').toBe(carried)
    recovered = `${String(Math.round((Date.now() - diedAt) / 1_000))} 秒で回収`
    expect(await page.evaluate(() => (window.__NERIMA_GAMES_QA__ as { stateChangingQaCommands: number } | undefined)?.stateChangingQaCommands)).toBe(0)
  } finally {
    testInfo.annotations.push({ type: 'status-value', description: recovered })
    testInfo.annotations.push({ type: 'status-threshold', description: '死因・座標が可視・300 秒以内に回収' })
    const qaCommands = await page.evaluate(() => (window.__NERIMA_GAMES_QA__ as { stateChangingQaCommands: number } | undefined)?.stateChangingQaCommands)
    if (qaCommands !== undefined) testInfo.annotations.push({ type: 'qa-state-changes', description: String(qaCommands) })
  }
})

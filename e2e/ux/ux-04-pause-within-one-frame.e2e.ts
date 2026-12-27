import { expect, test } from '@playwright/test'
import { escapePointerLock, lockPointer, lookAt, moveLook } from '../drivers/input'
import { pose } from '../drivers/observe'
import { callQa } from '../helpers/qa'
import { startGameSession } from '../helpers/session'
import { supplyWebKitMovement } from '../helpers/webkit-movement'

test('pointer lock loss pauses within one frame', { tag: ['@ux:4'] }, async ({ page, browserName }, testInfo) => {
  await supplyWebKitMovement(page, browserName)
  await startGameSession(page, 'ux-04')
  const body = page.locator('body')
  await expect(body).toHaveAttribute('data-mc-compose-boot', 'running')
  await lockPointer(page)
  expect(await page.evaluate(() => document.pointerLockElement === document.querySelector('#game-canvas'))).toBe(true)
  expect(await callQa<string>(page, 'pointer.state')).toBe('Locked')
  const before = await pose(page)
  await moveLook(page, 840, 360)
  await expect.poll(async () => Math.abs((await pose(page)).yawRadians - before.yawRadians)).toBeGreaterThan(0.01)
  const target = await pose(page)
  await lookAt(page, target.yawRadians + 0.2, target.pitchRadians)
  expect(Math.abs((await pose(page)).yawRadians - target.yawRadians - 0.2)).toBeLessThan(0.02)

  const pauseAtNextFrame = page.evaluate(() => new Promise<boolean>((resolve) => {
    document.addEventListener('pointerlockchange', () => {
      if (document.pointerLockElement !== null) return
      requestAnimationFrame(() => resolve(document.body.getAttribute('data-session-paused') === 'true'))
    }, { once: true })
  }))
  await escapePointerLock(page)
  const paused = await pauseAtNextFrame
  testInfo.annotations.push({ type: 'status-value', description: paused ? '1' : '2' })
  testInfo.annotations.push({ type: 'status-threshold', description: '1' })
  testInfo.annotations.push({ type: 'status-unit', description: 'frames' })
  expect(paused).toBe(true)
  await expect(page.getByTestId('pause-overlay')).toBeVisible()
  expect(await callQa<string>(page, 'pointer.state')).toBe('Unlocked')
  const snapshot = () => callQa<{ environmentalContact: { simulationElapsedSecs: number } }>(page, 'gameplay.snapshot')
  const stoppedAt = (await snapshot()).environmentalContact.simulationElapsedSecs
  await page.waitForTimeout(1000)
  expect((await snapshot()).environmentalContact.simulationElapsedSecs).toBe(stoppedAt)
  await page.getByTestId('resume-button').click()
  await expect(page.getByTestId('pause-overlay')).toBeHidden()
  await expect.poll(() => callQa<string>(page, 'pointer.state')).toBe('Locked')
  const changes = await page.evaluate(() => (window.__NERIMA_GAMES_QA__ as { stateChangingQaCommands: number } | undefined)?.stateChangingQaCommands)
  expect(changes).toBe(0)
  testInfo.annotations.push({ type: 'qa-state-changes', description: String(changes) })
})

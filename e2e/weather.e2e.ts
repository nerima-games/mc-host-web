import { expect, test, type Page } from '@playwright/test'

import { callQa, callQaWithFrames } from './helpers/qa'
import { startGameSession } from './helpers/session'
import { waitForSimulationProgress } from './helpers/simulation-wait'
import { recordStateChanges, startWorld, stateChangesOf, travel } from './helpers/world'

const LEDGER_TAGS = ['@ledger:worldgen/weather']
const STRUCK_PLAYER = 'weather-player'

type WeatherSnapshot = Readonly<{
  vitals: Readonly<{ healthPoints: number }>
  entities: ReadonlyArray<Readonly<{ id: string; healthPoints: number }>>
}>

const healthOf = ({ vitals, entities }: WeatherSnapshot): ReadonlyMap<string, number> =>
  new Map([[STRUCK_PLAYER, vitals.healthPoints], ...entities.map(({ id, healthPoints }) => [id, healthPoints] as const)])

const struckIds = async (page: Page): Promise<ReadonlyArray<string>> =>
  (await page.locator('#game-canvas').getAttribute('data-weather-damaged'))?.split(' ') ?? []

test('lightning flashes and hurts what stands under the open sky', { tag: LEDGER_TAGS }, async ({ page }, testInfo) => {
  test.setTimeout(120_000)
  await startGameSession(page, `lightning-${crypto.randomUUID()}`)
  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')
  await callQa(page, 'gameplay.setWeather')

  const flash = page.waitForFunction(
    () => document.querySelector('#game-canvas')?.getAttribute('data-weather-lightning') === 'true',
    undefined,
    { polling: 'raf', timeout: 100_000 },
  )
  let before: ReadonlyMap<string, number> = new Map()
  const struck = await waitForSimulationProgress(
    page,
    async () => {
      const { frames, value } = await callQaWithFrames<WeatherSnapshot>(page, 'gameplay.snapshot')
      const ids = await struckIds(page)
      if (ids.length === 0) before = healthOf(value)
      return { frames, value: ids }
    },
    (ids) => ids.length > 0,
    { description: 'lightning damage' },
  )
  const after = healthOf(await callQa<WeatherSnapshot>(page, 'gameplay.snapshot'))

  await flash
  for (const id of struck) {
    expect(before.get(id), `${id} was alive before the strike`).toBeGreaterThan(0)
    expect(after.get(id) ?? 0, `${id} lost health`).toBeLessThan(before.get(id)!)
  }
  recordStateChanges(testInfo, await stateChangesOf(page))
})

test('rains over the ocean and snows over snowy plains', { tag: LEDGER_TAGS }, async ({ page }, testInfo) => {
  await startWorld(page, `precipitation-${crypto.randomUUID()}`)
  await callQa(page, 'gameplay.setWeather')
  const canvas = page.locator('#game-canvas')

  for (const { x, falls } of [{ x: 8, falls: 'rain' }, { x: 104, falls: 'snow' }]) {
    await travel(page, { x, z: 8 })
    await expect(canvas).toHaveAttribute('data-weather-precipitation', falls)
    await expect(canvas).toHaveAttribute('data-weather-particles', /^[1-9]\d*$/u)
  }
  recordStateChanges(testInfo, await stateChangesOf(page))
})

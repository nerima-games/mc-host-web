import { stripVTControlCharacters } from 'node:util'

import { expect, type Page } from '@playwright/test'

import { callQa } from '../../helpers/qa'
import { autoStartSessions } from '../../helpers/session'
import { test } from '../cases/measured'

type Audio = { readonly cueIds: readonly string[]; readonly captions: readonly { readonly cueId: string }[] }

const running = (page: Page): Promise<void> =>
  expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running', { timeout: 120_000 })

const lockPointer = async (page: Page): Promise<void> => {
  await page.locator('#game-canvas').hover()
  await page.evaluate(() => {
    Object.defineProperty(document, 'pointerLockElement', { configurable: true, get: () => document.querySelector('#game-canvas') })
    document.dispatchEvent(new Event('pointerlockchange'))
  })
}

const boot = async (page: Page, session: string, mode: 'survival' | 'creative'): Promise<void> => {
  await autoStartSessions(page)
  await page.goto(`/?session=${session}&create=1&name=${session}&mode=${mode}`)
  await running(page)
  await lockPointer(page)
}

const audio = (page: Page): Promise<Audio> => callQa<Audio>(page, 'audio.snapshot')

test('G-14 every sound cue rings with its caption', { tag: ['@catalog:t2/G-14'] }, async ({ page }) => {
  const defects: string[] = []
  let checked = 0
  /** Runs the in-game action, then requires each cue to have rung and been captioned. */
  const expectCues = async (cues: readonly string[], act: () => Promise<unknown>): Promise<void> => {
    let captioned = new Set<string>()
    let rung: readonly string[] = []
    checked += cues.length * 2
    try {
      await act()
    } catch (error) {
      defects.push(`${cues.join()}: action failed: ${stripVTControlCharacters(String(error)).replace(/\s+/g, ' ').slice(0, 300)}`)
    }
    try {
      await expect.poll(async () => {
        const state = await audio(page)
        rung = state.cueIds
        captioned = new Set([...captioned, ...state.captions.map((caption) => caption.cueId)])
        return cues.every((cue) => rung.includes(cue) && captioned.has(cue))
      }, { timeout: 20_000, intervals: [100] }).toBe(true)
    } catch {
      for (const cue of cues) {
        if (!rung.includes(cue)) defects.push(`${cue} never rang (rang: ${rung.join()})`)
        else if (!captioned.has(cue)) defects.push(`${cue} rang without a caption (captioned: ${[...captioned].join()})`)
      }
    }
  }
  const click = async (button: 'left' | 'right', until: () => Promise<unknown>): Promise<void> => {
    await lockPointer(page)
    await page.mouse.down({ button })
    try {
      await until()
    } finally {
      await page.mouse.up({ button })
    }
  }
  const counted = (attribute: string) => async (): Promise<number> => Number(await page.locator('#game-canvas').getAttribute(attribute))

  await boot(page, 'catalog-s14-g14', 'survival')
  await expectCues(['inventoryOpen'], () => page.keyboard.press('KeyE'))
  await expectCues(['inventoryClose'], () => page.keyboard.press('KeyE'))
  await expectCues(['playerHurt'], () => callQa(page, 'gameplay.damage'))
  // The smoke fixture lays a stone floor.
  await expectCues(['footstepStone'], async () => {
    await callQa(page, 'gameplay.seedSmokeGroundingEncounter')
    await page.keyboard.down('KeyW')
    await page.waitForTimeout(5_000)
    await page.keyboard.up('KeyW')
  })
  await expectCues(['entityHit', 'mobDeath', 'itemPickup'], async () => {
    await callQa(page, 'gameplay.seedMeleeDropEncounter')
    const entities = async (): Promise<readonly string[]> => (await callQa<{ readonly entities: readonly { readonly id: string; readonly kind: string }[] }>(page, 'gameplay.snapshot'))
      .entities.flatMap(({ id, kind }) => kind === 'dropped_item' ? [] : [id])
    const seeded = await entities()
    // The swing must land before a silent cue means anything.
    await click('left', () => expect.poll(async () => {
      const alive = new Set(await entities())
      return seeded.every((id) => alive.has(id))
    }, { timeout: 30_000 }).toBe(false))
    await page.keyboard.down('KeyW')
    await page.waitForTimeout(3_000)
    await page.keyboard.up('KeyW')
  })

  await boot(page, 'catalog-s14-g14-creative', 'creative')
  await expectCues(['blockBreak'], async () => {
    await callQa(page, 'gameplay.seedCreativeBreakEncounter')
    const before = await counted('data-breaks-requested')()
    await click('left', () => expect.poll(counted('data-breaks-requested'), { timeout: 60_000 }).toBeGreaterThan(before))
  })
  await expectCues(['blockPlace'], async () => {
    await callQa(page, 'gameplay.seedCreativePlacementEncounter')
    const before = await counted('data-placements-requested')()
    await click('right', () => expect.poll(counted('data-placements-requested'), { timeout: 60_000 }).toBeGreaterThan(before))
  })

  test.info().annotations.push({ type: 'catalog-checked', description: `${String(checked)} checks, ${String(defects.length)} failed` })
  expect(defects, `${String(defects.length)} of ${String(checked)} checks failed`).toEqual([])
  test.skip(true, `checked ${String(checked)}, none failed; not checked: rainAmbient (the weather command only makes thunder), mobHurt, enchant, levelUp, achievementUnlock, thunderClap, the other footsteps, volume and panning`)
})

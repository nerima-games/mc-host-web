import { expect, type Page } from '@playwright/test'
import type { BlockType } from '@nerima-games/mc-kernel'
import { AudioVolume } from '@nerima-games/mc-audio'

import type { SessionState } from '../../../../apps/web/session-persistence'
import type { PlayerSettingsV1 } from '../../../../apps/web/settings'
import { lookAt } from '../../../drivers/input'
import { ensurePointerLock } from '../../../drivers/navigate'
import { observe } from '../../../drivers/observe'
import { test } from '../../cases/measured'
import {
  advance, baseState, cell, fill, isMusic, meterSound, openPlatform, peak, snapshot, sound, useOnto, within, Y, type Platform, type Voice,
} from './s14-audio-scene'

const AUDIBLE = 0.001

const cues = async (page: Page): Promise<ReadonlyArray<string>> =>
  (await observe<{ readonly cueIds: ReadonlyArray<string> }>(page, 'audio.snapshot')).cueIds

const open = async (page: Page, platform: Platform): Promise<void> => {
  await meterSound(page)
  await openPlatform(page, platform)
}

const music = async (page: Page): Promise<Voice | undefined> => {
  const found = await within(page, 60, async () => (await sound(page)).voices.find((voice) => isMusic(voice) && peak(voice) > AUDIBLE), (voice) => voice !== undefined)
  return found
}

/** What the voices started after `from` came to, once they have had time to ring out. */
const since = async (page: Page, from: number): Promise<ReadonlyArray<Voice>> => {
  await page.waitForTimeout(1_000)
  return (await sound(page)).voices.slice(from).filter((voice) => !isMusic(voice))
}

const footsteps = async (page: Page, floor: BlockType): Promise<ReadonlySet<string>> => {
  await openPlatform(page, { player: { x: 8.5, z: 14.5 }, floor })
  await lookAt(page, 0, 0)
  const before = (await cues(page)).length
  await page.keyboard.down('KeyW')
  await advance(page, 2)
  await page.keyboard.up('KeyW')
  return new Set((await cues(page)).slice(before).filter((cue) => cue.startsWith('footstep')))
}

test('U-03 the sound of a step depends on the ground', { tag: ['@catalog:t1/U-03'] }, async ({ page }) => {
  await meterSound(page)
  const lengths: (number | null)[] = []
  for (const [floor, cue] of [['grass_block', 'footstepGrass'], ['oak_planks', 'footstepWood'], ['stone', 'footstepStone']] as const) {
    expect([...await footsteps(page, floor)], `steps on ${floor}`).toEqual([cue])
    const steps = (await sound(page)).voices.filter((voice) => !isMusic(voice) && peak(voice) > AUDIBLE)
    expect(steps.length, `steps heard on ${floor}`).toBeGreaterThan(0)
    lengths.push(steps.at(-1)!.secs)
  }
  await test.info().attach('step-lengths.json', { body: JSON.stringify(lengths), contentType: 'application/json' })
})

const thunder = (): Partial<SessionState> => ({ weather: { ...baseState().weather, weather: 'thunder', remainingSecs: 600 } as SessionState['weather'] })

for (const { side, yaw } of [{ side: 'right', yaw: 0 }, { side: 'left', yaw: Math.PI }] as const) {
  // Thunder comes from the east; facing north puts it on the right, facing south on the left.
  test(`U-04 a sound from the ${side} is louder on the ${side}`, { tag: ['@catalog:t1/U-04'] }, async ({ page }) => {
    // Without a roof the lightning strikes the player, and the thunder comes from no side.
    await open(page, { player: { x: 8.5, z: 8.5 }, blocks: fill(cell(7, 7, Y + 3), cell(9, 9, Y + 3), 'stone'), state: thunder() })
    await lookAt(page, yaw, 0)
    const from = (await sound(page)).voices.length
    // The other sounds of this scene come from the player, so the thunder is the one that is off centre.
    const isThunder = (voice: Voice): boolean => !isMusic(voice) && !voice.loop && voice.pan !== 0 && peak(voice) > AUDIBLE
    const clap = await within(
      page,
      60,
      async () => (await sound(page)).voices.slice(from).find(isThunder),
      (voice) => voice !== undefined,
    )
    expect(clap, 'the thunder was heard').toBeDefined()
    // The meter keeps the loudest moment, so the whole clap has to pass first.
    const heard = (await since(page, from)).find(isThunder)!
    expect(Math.sign(heard.pan), 'the side it is panned to').toBe(side === 'right' ? 1 : -1)
    const [near, far] = side === 'right' ? [heard.right, heard.left] : [heard.left, heard.right]
    expect(near, `peak on the ${side} against the other side`).toBeGreaterThan(far * 1.5)
  })
}

test('U-04 a sound is quieter from farther away', { tag: ['@catalog:t1/U-04'] }, async ({ page }) => {
  await open(page, { player: { x: 8.5, z: 8.5 }, slots: [{ item: 'stone', count: 16 }] })
  // Sound starts with the first key press, which is itself too early to be heard.
  expect(await effect(page), 'sound is running').toBeGreaterThan(AUDIBLE)
  await ensurePointerLock(page)
  const placed = async (cells: ReadonlyArray<ReturnType<typeof cell>>): Promise<number> => {
    const from = (await sound(page)).voices.length
    for (const at of cells) {
      await useOnto(page, at)
      await advance(page, 0.5)
    }
    const heard = (await since(page, from)).filter((voice) => peak(voice) > AUDIBLE)
    expect(heard.length, 'blocks heard').toBeGreaterThanOrEqual(cells.length)
    return Math.max(...heard.map((voice) => peak(voice)))
  }
  // Four and a half blocks away against one and a half.
  const far = await placed([cell(7, 4), cell(8, 4), cell(9, 4)])
  // The middle one last: it stands in the way of the others.
  const near = await placed([cell(7, 7), cell(9, 7), cell(8, 7)])
  expect(near, 'peak close by against peak far away').toBeGreaterThan(far * 1.1)
})

type Volumes = Partial<Pick<PlayerSettingsV1, 'audioEnabled'>> & { readonly master?: number; readonly sfx?: number }

const openWith = (page: Page, { master, sfx, ...settings }: Volumes): Promise<void> => openPlatform(page, {
  player: { x: 8.5, z: 8.5 },
  settings: {
    ...settings,
    ...(master === undefined ? {} : { masterVolume: AudioVolume(master) }),
    ...(sfx === undefined ? {} : { sfxVolume: AudioVolume(sfx) }),
  },
})

/** The loudest of several openings of the inventory, which always sounds from the player. */
const effect = async (page: Page): Promise<number> => {
  const from = (await sound(page)).voices.length
  for (let press = 0; press < 6; press += 1) {
    await page.keyboard.press('KeyE')
    await page.waitForTimeout(700)
  }
  return Math.max(0, ...(await since(page, from)).map((voice) => peak(voice)))
}

test('U-05 the master volume scales everything that is heard', { tag: ['@catalog:t1/U-05'] }, async ({ page }) => {
  await meterSound(page)
  // The music alone is playing, so the output over the music is what the master volume does.
  const share = async (master: number): Promise<number> => {
    await openWith(page, { master })
    const track = await music(page)
    expect(track, `music at master volume ${String(master)}`).toBeDefined()
    await page.waitForTimeout(3_000)
    const { voices, output } = await sound(page)
    return output / Math.max(...voices.map((voice) => peak(voice)))
  }
  const [full, half, none] = [await share(1), await share(0.5), await share(0)]
  expect(full, 'output at master volume 1').toBeGreaterThan(0.5)
  expect(half / full, 'half the master volume').toBeGreaterThan(0.4)
  expect(half / full, 'half the master volume').toBeLessThan(0.6)
  expect(none, 'no master volume').toBeLessThan(AUDIBLE)
})

test('U-05 the effects volume scales the effects', { tag: ['@catalog:t1/U-05'] }, async ({ page }) => {
  await meterSound(page)
  const at = async (sfx: number): Promise<number> => {
    await openWith(page, { sfx })
    return effect(page)
  }
  const [full, half, none] = [await at(1), await at(0.5), await at(0)]
  expect(full, 'an effect at volume 1').toBeGreaterThan(AUDIBLE)
  expect(half / full, 'half the effects volume').toBeGreaterThan(0.4)
  expect(half / full, 'half the effects volume').toBeLessThan(0.6)
  expect(none, 'no effects volume').toBeLessThan(AUDIBLE)
})

test('U-05 muting silences music and effects', { tag: ['@catalog:t1/U-05'] }, async ({ page }) => {
  await meterSound(page)
  await openWith(page, { audioEnabled: false })
  await effect(page)
  await advance(page, 20)
  expect((await sound(page)).output, 'peak of the output').toBeLessThan(AUDIBLE)
})

test('U-06 rain and thunder are heard and clear weather is not', { tag: ['@catalog:t1/U-06'] }, async ({ page }) => {
  await meterSound(page)
  const heard: Record<string, { readonly loops: number; readonly claps: number }> = {}
  for (const weather of ['clear', 'rain', 'thunder'] as const) {
    await openPlatform(page, {
      player: { x: 8.5, z: 8.5 },
      state: { weather: { ...baseState().weather, weather, remainingSecs: 600 } as SessionState['weather'] },
    })
    // A strike comes every 24 seconds.
    await advance(page, 30)
    const voices = (await sound(page)).voices.filter((voice) => !isMusic(voice) && peak(voice) > AUDIBLE)
    heard[weather] = {
      loops: Math.min(1, voices.filter((voice) => voice.loop).length),
      claps: Math.min(1, voices.filter((voice) => !voice.loop && voice.pan !== 0).length),
    }
  }
  expect(heard).toEqual({
    clear: { loops: 0, claps: 0 },
    rain: { loops: 1, claps: 0 },
    thunder: { loops: 1, claps: 1 },
  })
})

test('U-06 a dark cave has sounds of its own', { tag: ['@catalog:t1/U-06'] }, async ({ page }) => {
  const floor = 20
  await open(page, {
    player: { x: 8.5, y: floor, z: 8.5 },
    blocks: [
      ...fill(cell(3, 3, floor - 1), cell(13, 13, floor + 4), 'stone'),
      ...fill(cell(4, 4, floor), cell(12, 12, floor + 3), 'air'),
    ],
  })
  await expect.poll(() => observe<string | null>(page, 'audio.scene')).toBe('cave')
  let from = (await sound(page)).voices.length
  // In the dark a cave sound comes within five minutes. What is heard while a mob is there may be the mob.
  const ambient = await within(
    page,
    330,
    async () => {
      const [{ voices }, { entities }] = [await sound(page), await snapshot(page)]
      if (entities.length > 0) from = voices.length
      return voices.slice(from).find((voice) => !isMusic(voice) && peak(voice) > AUDIBLE)
    },
    (voice) => voice !== undefined,
  )
  expect(ambient, 'a sound of the cave').toBeDefined()
})

test('U-07 the music starts and comes from a recording', { tag: ['@catalog:t1/U-07'] }, async ({ page }) => {
  await open(page, { player: { x: 8.5, z: 8.5 } })
  await expect(page.locator('body')).toHaveAttribute('data-music-track', /./u, { timeout: 60_000 })
  const track = await music(page)
  expect(track, 'a music track that is not silent').toBeDefined()
  const { output, oscillators } = await sound(page)
  expect(output, 'peak of the output').toBeGreaterThan(AUDIBLE)
  expect(oscillators, 'oscillators started').toBe(0)
})

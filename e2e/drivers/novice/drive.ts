import { getDisplayName, type ItemType } from '@nerima-games/mc-kernel'
import type { Page } from '@playwright/test'
import { Result } from 'effect'
import { lockPointer, moveLook } from '../input'
import type { NoviceAction, NovicePhrase } from '../novice-phrases'
import { seekWood } from './find-by-color'
import { readScreen } from './read-screen'

export type NoviceStep = { name: string; ms: number; result: 'pass' | 'fail' }
export type NoviceProgress = { steps: NoviceStep[]; confused: number }

const record = (progress: NoviceProgress, step: NoviceStep): void => {
  const previous = progress.steps.at(-1)
  if (previous?.name === step.name && previous.result === step.result) {
    previous.ms += step.ms
  } else if (progress.steps.length < 253) {
    progress.steps.push(step)
  } else if (previous?.name === '記録上限後の操作') {
    previous.ms += step.ms
    if (step.result === 'fail') previous.result = 'fail'
  } else {
    progress.steps.push({ name: '記録上限後の操作', ms: step.ms, result: step.result })
  }
}

const displayedGoal = (text: string, template: string): string | undefined => {
  const escaped = template.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\{n\\\}/g, '\\d+')
  return new RegExp(escaped).exec(text)?.[0]
}

const names = (item: ItemType): string[] => (['ja', 'en'] as const).map((language) =>
  Result.getOrThrow(getDisplayName({ kind: 'item', id: item, language })))

const recipe = async (page: Page, item: ItemType): Promise<boolean> => {
  for (const name of names(item)) {
    const buttons = page.getByRole('button', { name: new RegExp(`(?:place|配置|置く).*${name}|${name}.*(?:place|配置|置く)`, 'i') })
    const count = await buttons.count()
    for (let i = 0; i < count; i += 1) {
      const button = buttons.nth(i)
      if (await button.isVisible() && await button.isEnabled()) {
        await button.click()
        const output = page.getByRole('button', { name: new RegExp(`(?:output|結果|出力).*${name}`, 'i') })
        await output.first().click()
        return true
      }
    }
  }
  return false
}

const act = async (page: Page, action: NoviceAction, aria: string, explore: boolean): Promise<void> => {
  switch (action) {
    case 'mine':
      await lockPointer(page)
      await seekWood(page, explore)
      await page.keyboard.down('KeyW')
      await page.waitForTimeout(500)
      await page.keyboard.up('KeyW')
      await page.mouse.down({ button: 'left' })
      await page.waitForTimeout(2500)
      await page.mouse.up({ button: 'left' })
      return
    case 'inventory':
      await page.keyboard.press('KeyE')
      if (!await recipe(page, 'oak_planks')) throw new Error('板材のレシピまたは出力が見つからない')
      return
    case 'table':
      if (!await recipe(page, 'crafting_table')) throw new Error('作業台のレシピまたは出力が見つからない')
      return
    case 'place':
      {
        const labels = aria.split('\n').filter((line) => names('crafting_table').some((name) => line.includes(name)))
        const match = labels.map((line) => /(?:Hotbar slot|ホットバー)\s*(\d)/i.exec(line)).find((value) => value !== null)
        if (!match) throw new Error('ホットバーの作業台が見つからない')
        await page.keyboard.press('KeyE')
        await page.keyboard.press(`Digit${match[1]}`)
      }
      await lockPointer(page)
      await moveLook(page, 640, 500)
      await page.mouse.click(640, 360, { button: 'right' })
      await page.waitForTimeout(500)
      await page.mouse.click(640, 360, { button: 'right' })
      return
    case 'recipe':
      for (const item of ['oak_planks', 'stick', 'wooden_pickaxe'] as const) {
        if (await recipe(page, item) && item === 'wooden_pickaxe') return
      }
      throw new Error('木のツルハシのレシピまたは出力が見つからない')
  }
}

export const driveNovice = async (page: Page, phrases: readonly NovicePhrase[], progress: NoviceProgress): Promise<void> => {
  const started = performance.now()
  let lastGoal = ''
  let lastChange = started
  while (performance.now() - started < 600_000) {
    const screen = await readScreen(page)
    const text = `${screen.aria}\n${screen.text.join('\n')}`
    const phrase = phrases.find((entry) => text.includes(entry.text) && displayedGoal(text, entry.goal) !== undefined)
    if (!phrase) throw new Error('観測点の欠落: 目標パネル・ヒント（S2-D1・HW-1・U12）')
    const goal = displayedGoal(text, phrase.goal) ?? ''
    const now = performance.now()
    let explore = false
    if (goal !== lastGoal) { lastGoal = goal; lastChange = now }
    else if (now - lastChange >= 30_000) {
      const intervals = Math.floor((now - lastChange) / 30_000)
      progress.confused += intervals
      lastChange += intervals * 30_000
      explore = true
    }
    const step: NoviceStep = { name: phrase.text, ms: 0, result: 'fail' }
    try {
      await act(page, phrase.action, screen.aria, explore)
      step.result = 'pass'
    } finally {
      step.ms = performance.now() - now
      record(progress, step)
    }
    if (phrase.action === 'recipe') return
    await page.waitForTimeout(1000)
  }
  throw new Error('木のツルハシを 600 秒以内に作れなかった')
}

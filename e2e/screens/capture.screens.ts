import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

import { devices, expect, test, type Page } from '@playwright/test'

import { E2E_DEBUG_BASE_URL } from '../../playwright.config'
import { captureStableScreen, readVisibleText, screenRootSelector } from '../helpers/screens'
import { SCREEN_CATALOG, SCREEN_CATALOG_COMPLETE, type ScreenEntry } from './catalog'
import { approvalCaption, approvedBaseline, compareImages, ImageDimensionsMismatch } from './compare'

type Check = {
  id: string
  title: string
  group: 'screen' | 'ux' | 'audit'
  owner: string
  verdict: 'pass' | 'fail' | 'missing'
  reason?: string
  value?: number
  threshold?: string
  evidence: { kind: 'image' | 'imageDiff' | 'json'; path: string; caption?: string }[]
  testRef: { file: string }
  measuredAt: string
}

type StateResult = {
  checks: Check[]
  internalIds: number
  textMissing: boolean
  localizationFailures: number
  fontFailures: number
  qaCommands: number
}

const LANGUAGES = ['ja', 'en'] as const
const VIEWPORTS = [{ width: 1280, height: 720 }, { width: 844, height: 390 }] as const

const outputDirectory = (): string => path.join(test.info().project.outputDir, 'screens')
const resultPath = (entry: ScreenEntry): string => path.join(outputDirectory(), 'states', `${entry.screen}-${entry.state}.json`)
const screenCheckId = (entry: ScreenEntry, language: string, width: number): string => `screen/${entry.screen}/${entry.state}/${language}/${width}`
const screenCheck = (entry: ScreenEntry, id: string, measuredAt: string): Pick<Check, 'id' | 'title' | 'group' | 'owner' | 'threshold' | 'testRef' | 'measuredAt'> => ({
  id, title: entry.title, group: 'screen', owner: 'mc-host-web', threshold: '≤ 0.1%', testRef: { file: 'e2e/screens/capture.screens.ts' }, measuredAt,
})

const readOptional = async (file: string): Promise<Buffer | undefined> => {
  try { return await readFile(file) } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

const setLanguage = async (page: Page, language: 'ja' | 'en'): Promise<void> => {
  const result = await page.evaluate(async (value) => {
    const qa = Reflect.get(window, '__NERIMA_GAMES_QA__') as {
      dispatch: (namespace: string, operation: string, input: unknown) => Promise<unknown>
    }
    return qa.dispatch('screens.debug', 'setLanguage', value)
  }, language)
  expect(result).toMatchObject({ _tag: 'Success' })
  await expect(page.locator('html')).toHaveAttribute('lang', language)
}

for (const entry of SCREEN_CATALOG) {
  test(`capture ${entry.screen}/${entry.state}`, async ({ browser }) => {
    const output = outputDirectory()
    await mkdir(path.dirname(resultPath(entry)), { recursive: true })
    const measuredAt = new Date().toISOString()
    const result: StateResult = { checks: [], internalIds: 0, textMissing: false, localizationFailures: 0, fontFailures: 0, qaCommands: 0 }
    const writeEvidence = async (name: string, bytes: Buffer): Promise<string> => {
      await writeFile(path.join(output, name), bytes)
      return `screens/${name}`
    }
    const context = await browser.newContext({ ...devices['Desktop Chrome'], baseURL: E2E_DEBUG_BASE_URL, deviceScaleFactor: 1, hasTouch: entry.touch === true })
    const page = await context.newPage()
    await entry.arrange(page)
    const japaneseStructures = new Map<number, string>()
    const fontsLoaded = await page.evaluate(async () => {
      const results = await Promise.all(['16px DotGothic16', '16px "Noto Sans JP"', '16px "JetBrains Mono"'].map((font) => document.fonts.load(font)))
      return results.every((faces) => faces.length > 0 && faces.every((face) => face.status === 'loaded'))
    })
    if (!fontsLoaded) result.fontFailures += 1
    const root = screenRootSelector(entry.screen, entry.state, entry.root)
    for (const language of LANGUAGES) {
      await setLanguage(page, language)
      for (const viewport of VIEWPORTS) {
        await page.setViewportSize(viewport)
        const id = screenCheckId(entry, language, viewport.width)
        const name = `${entry.screen}-${entry.state}-${language}-${viewport.width}`
        const screenshot = await captureStableScreen(page, root, `${entry.screen}/${entry.state}`, entry.world)
        const evidence: Check['evidence'] = [{ kind: 'image', path: await writeEvidence(`${name}-actual.png`, screenshot), caption: '今' }]
        const baselinePath = path.join('e2e/screens/__baseline__', entry.screen, entry.state, `${language}-${viewport.width}.png`)
        if (process.env['SCREENS_UPDATE'] === '1') {
          await mkdir(path.dirname(baselinePath), { recursive: true })
          await writeFile(baselinePath, screenshot)
        }
        const baseline = await readOptional(baselinePath)
        const approvalsBytes = await readOptional(path.join('e2e/screens/approvals', `${entry.screen}.json`))
        const approval = baseline === undefined || approvalsBytes === undefined ? undefined : approvedBaseline(JSON.parse(approvalsBytes.toString('utf8')) as unknown, id, baseline)
        let verdict: Check['verdict'] = 'missing'
        let reason: string | undefined = '基準画像が未承認'
        let value: number | undefined
        if (baseline !== undefined) {
          evidence.push({ kind: 'image', path: await writeEvidence(`${name}-baseline.png`, baseline), caption: '基準' })
          try {
            const comparison = compareImages(screenshot, baseline)
            evidence.push({ kind: 'imageDiff', path: await writeEvidence(`${name}-diff.png`, comparison.diff), caption: '差分' })
            value = comparison.fraction
            if (approval !== undefined) {
              verdict = comparison.matches ? 'pass' : 'fail'
              reason = comparison.matches ? undefined : '画像の差が 0.1% を超えました'
            }
          } catch (error) {
            if (!(error instanceof ImageDimensionsMismatch)) throw error
            if (approval !== undefined) { verdict = 'fail'; reason = '画像の寸法が一致しません' }
          }
          if (approval !== undefined) {
            evidence.push({ kind: 'json', path: await writeEvidence(`${name}-approval.json`, Buffer.from(JSON.stringify(approval, null, 2))), caption: approvalCaption(approval) })
          }
        }
        result.checks.push({ ...screenCheck(entry, id, measuredAt), verdict, ...(reason === undefined ? {} : { reason }), ...(value === undefined ? {} : { value }), evidence })
        const text = await readVisibleText(page)
        if (text.kind === 'missing') result.textMissing = true
        else result.internalIds += text.text.reduce((count, line) => count + [...line.matchAll(/(^|\s)[a-z0-9_]+:[a-z0-9_]+|\b[a-z]+_[a-z_]+\b/g)].length, 0)
        const structure = await page.locator(root).first().evaluate((root) => JSON.stringify(Array.from(root.querySelectorAll('*'), (node) => [node.tagName, node.getAttribute('role'), node.getAttribute('data-mx-ui')])))
        if (language === 'ja') japaneseStructures.set(viewport.width, structure)
        else if (structure !== japaneseStructures.get(viewport.width)) result.localizationFailures += 1
      }
    }
    const stateChanges: unknown = await page.evaluate(() => Reflect.get(window.__NERIMA_GAMES_QA__ ?? {}, 'stateChangingQaCommands'))
    if (typeof stateChanges !== 'number' || !Number.isSafeInteger(stateChanges) || stateChanges < 0) throw new Error('QA command count is unavailable')
    result.qaCommands = stateChanges
    await context.close()
    await writeFile(resultPath(entry), JSON.stringify(result))
    expect(result.checks.filter((check) => check.verdict === 'fail')).toEqual([])
    expect(result).toMatchObject({ internalIds: 0, localizationFailures: 0, fontFailures: 0 })
  })
}

test.afterAll(async () => {
  const output = outputDirectory()
  await mkdir(output, { recursive: true })
  const measuredAt = new Date().toISOString()
  const checks: Check[] = []
  let internalIds = 0
  let textMissing = false
  let localizationFailures = 0
  let fontFailures = 0
  let qaCommands = 0
  let uncaptured = 0
  for (const entry of SCREEN_CATALOG) {
    const bytes = await readOptional(resultPath(entry))
    if (bytes === undefined) {
      uncaptured += 1
      for (const language of LANGUAGES) {
        for (const viewport of VIEWPORTS) {
          checks.push({ ...screenCheck(entry, screenCheckId(entry, language, viewport.width), measuredAt), verdict: 'missing', reason: '撮影が完了していません', evidence: [] })
        }
      }
      continue
    }
    const result = JSON.parse(bytes.toString('utf8')) as StateResult
    checks.push(...result.checks)
    internalIds += result.internalIds
    textMissing ||= result.textMissing
    localizationFailures += result.localizationFailures
    fontFailures += result.fontFailures
    qaCommands += result.qaCommands
    if (!Number.isSafeInteger(qaCommands)) throw new Error('QA command count overflow')
  }
  const complete = SCREEN_CATALOG_COMPLETE && uncaptured === 0
  const common: Pick<Check, 'owner' | 'evidence' | 'testRef' | 'measuredAt'> = { owner: 'mc-host-web', evidence: [], testRef: { file: 'e2e/screens/capture.screens.ts' }, measuredAt }
  const textVerdict = internalIds > 0 ? 'fail' : textMissing || !complete ? 'missing' : 'pass'
  const textReason = internalIds > 0 ? '内部 ID が表示されています' : textMissing ? 'ui.visibleText を観測できません' : '全画面の走査が未完了です'
  checks.push({ ...common, id: 'ux/8', title: '内部 ID を出さない', group: 'ux', verdict: textVerdict, value: internalIds, threshold: '0', ...(textVerdict === 'pass' ? {} : { reason: textReason }) })
  checks.push({ ...common, id: 'audit/UI1/display-names', title: '表示名', group: 'audit', verdict: textVerdict, value: internalIds, threshold: '0', ...(textVerdict === 'pass' ? {} : { reason: textReason }) })
  const localizationVerdict = localizationFailures > 0 || fontFailures > 0 ? 'fail' : complete ? 'pass' : 'missing'
  checks.push({ ...common, id: 'audit/UI4/localization', title: 'ローカライズ', group: 'audit', verdict: localizationVerdict, ...(localizationVerdict === 'pass' ? {} : { reason: localizationFailures > 0 ? '言語間の構造が一致しません' : fontFailures > 0 ? '書体を読み込めません' : '全画面の確認が未完了です' }) })
  await writeFile(path.join(output, 'checks.json'), JSON.stringify(checks, null, 2))
  await writeFile(path.join(output, 'checks.json.qa'), String(qaCommands))
})

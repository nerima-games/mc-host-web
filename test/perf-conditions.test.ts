import type { Page } from '@playwright/test'
import { expect, it } from 'vitest'
import { prepareConditions } from '../perf/conditions'

it('records missing conditions and executes supplied setup', async () => {
  const page = {} as Page
  expect(await prepareConditions(page, {})).toEqual({ fixedPose: 'unset', freezeAdaptive: 'unset', teleport: 'unset', realInput: 'unset' })
  const calls: Array<string> = []
  const result = await prepareConditions(page, {
    fixedPose: async () => { calls.push('pose') },
    freezeAdaptive: async () => { calls.push('freeze') },
    teleport: async () => {},
    realInput: async () => {},
  })
  expect(calls).toEqual(['pose', 'freeze'])
  expect(result).toEqual({ fixedPose: 'set', freezeAdaptive: 'set', teleport: 'unset', realInput: 'unset' })
})

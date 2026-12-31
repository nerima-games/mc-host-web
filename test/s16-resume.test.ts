import type { Page } from '@playwright/test'
import { expect, it, vi } from 'vitest'

vi.mock('../e2e/catalog/cases/measured', () => ({ test: vi.fn() }))

import { resume } from '../e2e/catalog/exec/s16-random-play.catalog'

it('resumes after death arrives immediately after the first death check', async () => {
  let dead = false
  let locked = false
  let firstCheck = true
  let respawns = 0
  const respawn = {
    isVisible: async () => {
      const visible = dead
      if (firstCheck) {
        firstCheck = false
        dead = true
      }
      return visible
    },
    click: async () => {
      if (!dead) throw new Error('respawn is not visible')
      dead = false
      respawns += 1
    },
  }
  const page = {
    getByRole: () => respawn,
    evaluate: async (_read: unknown, command?: string) => command === 'gameplay.snapshot' ? { dead } : locked,
    locator: (selector: string) => selector === '[data-pause-action="resume"]'
      ? { isVisible: async () => false }
      : { click: async () => { if (dead) throw new Error('death screen blocks input'); locked = true } },
    waitForFunction: async () => { if (!locked) throw new Error('pointer is not locked') },
    waitForTimeout: async () => {},
    keyboard: { press: async () => {} },
  } as unknown as Page

  await expect(resume(page)).resolves.toBe(true)
  expect({ dead, locked, respawns }).toEqual({ dead: false, locked: true, respawns: 1 })
})

it.each([false, true])('checks death before accepting an existing pointer lock (dead=%s)', async (initiallyDead) => {
  let dead = initiallyDead
  let respawns = 0
  const page = {
    getByRole: () => ({
      isVisible: async () => dead,
      click: async () => { dead = false; respawns += 1 },
    }),
    evaluate: async (_read: unknown, command?: string) => command === 'gameplay.snapshot' ? { dead } : true,
  } as unknown as Page

  await expect(resume(page)).resolves.toBe(initiallyDead)
  expect(dead).toBe(false)
  expect(respawns).toBe(initiallyDead ? 1 : 0)
})

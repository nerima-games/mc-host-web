import { expect, type Browser, type Page } from '@playwright/test'
import { walkTo } from '../../../drivers/navigate'
import { advance, floor, press, seenPlayer, snapshot, withServer, Y, type Player } from './s12-multiplayer-server'

const SYNC_MS = 30_000
const WALK_MS = 240_000

export const traceLook = async (page: Page, label: string): Promise<void> => {
  page.on('console', (message) => {
    if (message.text().startsWith('[look-observation]')) console.log(label, message.text())
  })
  await page.evaluate(() => {
    let count = 0
    let pendingFrame = false
    let frameX = 0
    let frameY = 0
    console.info('[look-observation]', JSON.stringify({
      pointerLock: document.pointerLockElement?.id ?? null,
      focus: document.hasFocus(),
      paused: document.body.getAttribute('data-session-paused'),
    }))
    document.addEventListener('mousemove', (event) => {
      if (count++ >= 40) return
      frameX += event.movementX
      frameY += event.movementY
      if (!pendingFrame) {
        pendingFrame = true
        requestAnimationFrame(() => {
          console.info('[look-observation]', JSON.stringify({ frameX, frameY }))
          pendingFrame = false
          frameX = 0
          frameY = 0
        })
      }
      console.info('[look-observation]', JSON.stringify({
        movementX: event.movementX,
        movementY: event.movementY,
        trusted: event.isTrusted,
        target: (event.target as Element | null)?.id,
        pointerLock: document.pointerLockElement?.id ?? null,
        focus: document.hasFocus(),
        paused: document.body.getAttribute('data-session-paused'),
      }))
      if (count === 1 || count === 40) {
        const qa = window.__NERIMA_GAMES_QA__
        if (qa !== undefined) {
          void qa.dispatch('pointer', 'state', null).then((state) => {
            console.info('[look-observation]', JSON.stringify({ uiPointerState: state }))
          })
        }
      }
    }, true)
  })
}

const tracedPages = new WeakSet<Page>()
const strike = async (page: Page, target: { x: number; y: number; z: number }): Promise<void> => {
  if (!tracedPages.has(page)) {
    await traceLook(page, 'pvp')
    tracedPages.add(page)
  }
  await page.bringToFront()
  await page.evaluate(() => {
    console.info('[look-observation]', JSON.stringify({
      stage: 'before-press',
      pointerLock: document.pointerLockElement?.id ?? null,
      focus: document.hasFocus(),
      paused: document.body.getAttribute('data-session-paused'),
    }))
  })
  await press(page, target, 'left')
}

const observeAttacks = async (page: Page, attacks: string[]): Promise<void> => {
  await page.routeWebSocket(/^ws:\/\/127\.0\.0\.1:/, (client) => {
    const upstream = client.connectToServer()
    let entityObservations = 0
    client.onMessage((data) => {
      const frame = JSON.parse(String(data)) as { readonly _tag?: string; readonly message?: { readonly _tag?: string } }
      const tag = (frame.message ?? frame)._tag
      if (tag === 'PlayerAttackCommand' || tag === 'EntityAttackCommand') attacks.push(tag)
      upstream.send(data)
    })
    upstream.onMessage((data) => {
      try {
        const frame = JSON.parse(String(data)) as { readonly _tag?: string; readonly revision?: number; readonly entityId?: string; readonly message?: { readonly _tag?: string; readonly revision?: number; readonly entityId?: string; readonly entities?: ReadonlyArray<{ readonly entityId?: string }>; readonly entity?: { readonly entityId?: string } }; readonly entities?: ReadonlyArray<{ readonly entityId?: string }>; readonly entity?: { readonly entityId?: string } }
        const message = frame.message ?? frame
        if (entityObservations < 50 && ['WorldSnapshot', 'AuthoritativeSnapshot', 'EntitySpawnDelta', 'EntityUpdateDelta', 'EntityDespawnDelta'].includes(message._tag ?? '')) {
          entityObservations += 1
          console.log('[entity-observation]', JSON.stringify({ tag: message._tag, revision: message.revision, ids: message.entities?.map((entity) => entity.entityId), entity: message.entity?.entityId ?? message.entityId }))
        }
      } catch {
        console.log('[entity-observation] non-JSON frame')
      }
      client.send(data)
    })
  })
}

export const playerCombat = async (browser: Browser): Promise<void> => {
  const attacks: string[] = []
  await withServer(browser, {
    players: {
      alice: { at: { x: 8.5, y: Y, z: 15.5 }, item: { item: 'iron_sword', count: 1 } },
      bob: { at: { x: 8.5, y: Y, z: 8.5 }, item: { item: 'iron_sword', count: 1 } },
    },
    blocks: floor([0, 0], [15, 17]),
  }, async ({ alice, bob }) => {
    await expect.poll(() => seenPlayer(alice!.page, bob!.name), { timeout: SYNC_MS }).toBeDefined()
    await expect.poll(() => seenPlayer(bob!.page, alice!.name), { timeout: SYNC_MS }).toBeDefined()
    const health = async ({ page }: Player): Promise<number> => (await snapshot(page)).vitals.healthPoints
    const standing = async ({ page }: Player) => (await snapshot(page)).pose.feetPosition
    const farHealth = await health(bob!)
    const farTarget = await standing(bob!)
    await strike(alice!.page, { x: farTarget.x, y: farTarget.y + 1, z: farTarget.z })
    await advance(alice!.page, 1)
    expect(await health(bob!), 'a player beyond reach takes no damage').toBe(farHealth)
    expect(await walkTo(alice!.page, { x: 8.5, y: Y, z: 10.5 }, { timeoutMs: WALK_MS }), 'alice walked into reach').toBe(true)
    const before = await health(bob!)
    const target = await standing(bob!)
    await strike(alice!.page, { x: target.x, y: target.y + 1, z: target.z })
    await expect.poll(() => attacks.length, { timeout: SYNC_MS }).toBe(1)
    await expect.poll(() => health(bob!), { timeout: SYNC_MS }).toBeLessThan(before)
    await advance(alice!.page, 1)
    expect(attacks).toEqual(['PlayerAttackCommand'])
    for (const [attacker, victim] of [[alice!, bob!], [bob!, alice!]] as const) {
      const before = await health(victim)
      for (let swing = 0; swing < 5 && await health(victim) >= before; swing += 1) {
        const target = await standing(victim)
        await strike(attacker.page, { x: target.x, y: target.y + 1, z: target.z })
        await advance(attacker.page, 1)
      }
      expect(await health(victim), `${victim.name}’s health after ${attacker.name} struck five times`).toBeLessThan(before)
    }
    for (let swing = 0; swing < 10 && await health(bob!) > 0; swing += 1) {
      const target = await standing(bob!)
      await strike(alice!.page, { x: target.x, y: target.y + 1, z: target.z })
      await advance(alice!.page, 1)
    }
    await expect.poll(() => health(bob!), { timeout: SYNC_MS }).toBe(0)
    const respawn = bob!.page.getByRole('button', { name: 'リスポーン' })
    await expect(respawn).toBeVisible({ timeout: SYNC_MS })
    await respawn.click()
    await expect.poll(() => health(bob!), { timeout: SYNC_MS }).toBe(20)
  }, {
    alice: (page) => observeAttacks(page, attacks),
  })
}

export const mobInFrontOfPlayer = async (browser: Browser): Promise<void> => {
  const attacks: string[] = []
  await withServer(browser, {
    players: {
      alice: { at: { x: 7.5, y: Y, z: 10.5 }, item: { item: 'iron_sword', count: 1 } },
      bob: { at: { x: 9.5, y: Y, z: 8.5 } },
    },
    blocks: floor([0, 0], [15, 15]),
    entities: [{ _tag: 'living', entityId: 'pvp-villager', entityType: 'villager', at: { x: 8.5, y: Y, z: 9.5 }, health: 4, maxHealth: 20 }],
  }, async ({ alice, bob }) => {
    await expect.poll(async () => (await snapshot(alice!.page)).renderedEntities.some(({ id }) => id === 'authoritative:pvp-villager'), { timeout: SYNC_MS }).toBe(true)
    await expect.poll(() => seenPlayer(alice!.page, bob!.name), { timeout: SYNC_MS }).toBeDefined()
    expect(attacks).toEqual([])
    await strike(alice!.page, { x: 8.5, y: Y + 1, z: 9.5 })
    await expect.poll(() => attacks.length, { timeout: SYNC_MS }).toBe(1)
    await expect.poll(async () => (await snapshot(alice!.page)).renderedEntities.some(({ id }) => id === 'authoritative:pvp-villager'), { timeout: SYNC_MS }).toBe(false)
    await advance(alice!.page, 1)
    expect(attacks).toEqual(['EntityAttackCommand'])
    expect((await snapshot(bob!.page)).vitals.healthPoints).toBe(20)
  }, { alice: (page) => observeAttacks(page, attacks) })
}

export const playerBehindBlock = async (browser: Browser): Promise<void> => {
  const attacks: string[] = []
  await withServer(browser, {
    players: {
      alice: { at: { x: 8.5, y: Y, z: 10.5 }, item: { item: 'iron_sword', count: 1 } },
      bob: { at: { x: 8.5, y: Y, z: 8.5 } },
    },
    blocks: [...floor([0, 0], [15, 15]), { at: { x: 8, y: Y + 1, z: 9 }, block: 'stone' }],
  }, async ({ alice, bob }) => {
    await expect.poll(() => seenPlayer(alice!.page, bob!.name), { timeout: SYNC_MS }).toBeDefined()
    const before = (await snapshot(bob!.page)).vitals.healthPoints
    const target = (await snapshot(bob!.page)).pose.feetPosition
    await strike(alice!.page, { x: target.x, y: target.y + 1, z: target.z })
    await advance(alice!.page, 1)
    expect((await snapshot(bob!.page)).vitals.healthPoints).toBe(before)
    expect(attacks).toEqual([])
  }, { alice: (page) => observeAttacks(page, attacks) })
}

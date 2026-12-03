/**
 * docs/e2e-triage.md §3.1 — the four smoke tests that stay in mc-compose.
 *
 * PRE-AUDIT FIRST CUT (叩き台).
 *
 * The reference implementation's `e2e/smoke/` is 7 tests / 104 LOC. Three were
 * DEMOTEd to mx-ui and have been written there (#2, #5, #6). These are the
 * other four: #1, #3, #4, #7.
 *
 * ---------------------------------------------------------------------------
 * What these are allowed to assert, and what would make them worthless
 * ---------------------------------------------------------------------------
 *
 * docs/testing.md §3.4 names the failure mode this file must not become: a
 * suite composed of fakes verifies the fakes. So every assertion below is about
 * the three REAL modules the page composes (mc-render, mx-ui, mx-redstone), and
 * where a claim cannot yet be made about real code it is marked `fixme` with
 * the measurement that says why — never softened into something that passes.
 *
 * §0 of the triage puts it as "主張を運ぶ": `does not crash` is not a claim.
 * #16 and #17 are OBSOLETE in the triage for exactly that reason, and nothing
 * here is allowed to reintroduce the shape.
 */
import { writeFile } from 'node:fs/promises'

import { expect, test, type ConsoleMessage, type Page } from '@playwright/test'

import { callQa } from './helpers/qa'
import { startGameSession } from './helpers/session'
import { waitForSimulationProgress } from './helpers/simulation-wait'

/** docs/testing.md §3.3. Deliberately not the reference's `__TS_MINECRAFT_QA__`. */
const QA_GLOBAL_KEY = '__NERIMA_GAMES_QA__'

/**
 * Collect everything that would count as a fatal startup error.
 *
 * `pageerror` and not merely `console.error`: an uncaught exception during
 * module evaluation does NOT always reach the console as an error record, and
 * that is the exact failure #3 exists to catch — the entry point throwing
 * before it ever composes anything.
 *
 * The reference's `helpers/console-monitor.ts` is the ancestor of this
 * (docs/e2e-triage.md §6 assigns it to mc-compose). It is inline rather than
 * extracted because there is one consumer; extract it at the second.
 */
type PageFaults = {
  readonly consoleErrors: ReadonlyArray<string>
  readonly pageErrors: ReadonlyArray<string>
}

const watchForFaults = (page: Page): PageFaults => {
  const consoleErrors: Array<string> = []
  const pageErrors: Array<string> = []

  page.on('console', (message: ConsoleMessage) => {
    if (message.type() === 'error') {
      consoleErrors.push(message.text())
    }
  })
  page.on('pageerror', (error: Error) => {
    pageErrors.push(`${error.name}: ${error.message}`)
  })

  return { consoleErrors, pageErrors }
}

const bootState = (page: Page): Promise<string | null> =>
  page.locator('body').getAttribute('data-mc-compose-boot')

const framesDrawn = async (page: Page): Promise<number> => {
  const raw = await page.locator('body').getAttribute('data-frames')
  return raw === null ? 0 : Number(raw)
}

const settleOnSmokeTerrain = async (page: Page): Promise<void> => {
  await expect
    .poll(
      () =>
        page.evaluate(
          ([key, command]) =>
            typeof (globalThis as unknown as Record<string, Record<string, unknown>>)[key]?.[command],
          [QA_GLOBAL_KEY, 'dispatch'] as const,
        ),
      { timeout: 15_000 },
    )
    .toBe('function')
  await callQa(page, 'gameplay.seedSmokeGroundingEncounter')
  // Settling onto the ground is physics simulated over several frames, not
  // instant on spawn — see waitForSimulationProgress.
  await waitForSimulationProgress(
    page,
    () => page.locator('#game-canvas').evaluate((element) => ({
      frames: Number(document.body.getAttribute('data-frames')),
      value: element.getAttribute('data-player-grounded'),
    })),
    (value) => value === 'true',
    { description: 'player settles onto smoke terrain' },
  )
}

test.describe('smoke — the composed frame in a real browser', () => {
  /**
   * #1 `WebGL2 canvas is present and active`.
   *
   * UNBLOCKED. It was `fixme` because mc-render drew nothing — `render:draw`
   * was `Ref.update(state.framesDrawn, (drawn) => drawn + 1)` and the
   * repository had no `three` dependency and no `getContext` call anywhere. It
   * now has `application/world-renderer.ts`, whose `makeWorldRenderer` runs
   * `new WebGLRenderer({ canvas })`, and `apps/web/main.ts` hands it the
   * element and the `three` namespace.
   *
   * ---------------------------------------------------------------------------
   * THE OBVIOUS ASSERTION IS WORTHLESS, AND THIS WAS MEASURED
   * ---------------------------------------------------------------------------
   *
   * The `fixme` body this replaces was:
   *
   *   canvas instanceof HTMLCanvasElement && canvas.getContext('webgl2') !== null
   *
   * IT PASSES WITH NO RENDERER AT ALL. `getContext` is a CONSTRUCTOR, not an
   * accessor: called on a canvas that has none, it creates one and returns it.
   * So the assertion is satisfied by the test itself, on any `<canvas>` in any
   * page. This was confirmed by running it against the previous
   * `apps/web/main.ts` — the one with no renderer — where it went green.
   *
   * That is docs/testing.md §3.4's "偽物のモジュールを4つ作って合成すれば、検証
   * されるのは偽物である" in its purest form: the test was verifying itself. The
   * row was `fixme` for a true reason, and had it ever been un-`fixme`d as
   * written it would have gone green without mc-render moving.
   *
   * So the claim is carried by two assertions that a test CANNOT satisfy for
   * itself, and the naive one is kept only as a postscript:
   *
   *   1. `getContext('2d')` RETURNS NULL. A canvas holds one context, and a
   *      request for an incompatible type on a canvas that already has one is
   *      specified to return null. Null therefore means SOMEBODY ELSE GOT HERE
   *      FIRST — and this is asked before anything in this file has touched the
   *      canvas, so that somebody is mc-render. On a bare canvas it returns a
   *      `CanvasRenderingContext2D` and this test fails.
   *   2. `canvas.width` EQUALS ITS LAYOUT WIDTH. A canvas with no width
   *      attribute is 300x150 regardless of its CSS size, and `index.html`
   *      gives it none — only `renderer.setSize(clientWidth, clientHeight,
   *      false)` inside mc-render makes the two agree. 1280, not 300.
   *
   * ---------------------------------------------------------------------------
   * What this still does NOT assert
   * ---------------------------------------------------------------------------
   *
   * That the whole generated world is pixel-perfect. The generated world now
   * reaches the page through the pinned mc-worldgen and mc-render path; the
   * smoke assertion only proves that the renderer owns a live canvas. World
   * geometry and fixture pixels belong to the dedicated browser E2E paths.
   */
  test('#1 WebGL2 canvas is present and active', async ({ page }) => {
    await startGameSession(page)
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

    const probe = await page.evaluate(() => {
      const canvas = document.getElementById('game-canvas')
      if (!(canvas instanceof HTMLCanvasElement)) {
        return undefined
      }
      // FIRST, before this file has touched the canvas: null here means a
      // context of an incompatible type already exists, i.e. mc-render's.
      const twoDimensional = canvas.getContext('2d')
      const gl = canvas.getContext('webgl2')
      return {
        somebodyElseHoldsAContext: twoDimensional === null,
        bufferWidth: canvas.width,
        bufferHeight: canvas.height,
        layoutWidth: canvas.clientWidth,
        layoutHeight: canvas.clientHeight,
        audioSamples: Number(canvas.dataset['audioSamples']),
        atlasSize: canvas.dataset['atlasSize'],
        hasWebgl2: gl !== null,
        lost: gl === null || gl.isContextLost(),
      }
    })

    expect(probe).toBeDefined()
    // The two that a test cannot satisfy for itself.
    expect(probe?.somebodyElseHoldsAContext).toBe(true)
    expect(probe?.bufferWidth).toBe(probe?.layoutWidth)
    expect(probe?.bufferHeight).toBe(probe?.layoutHeight)
    expect(probe?.layoutWidth).toBeGreaterThan(0)
    expect(probe?.audioSamples).toBeGreaterThan(0)
    // ATLAS_COLUMNS=32, ATLAS_ROWS=32, TILE_PIXELS=16, TILE_GUTTER_PIXELS=16: each axis is 32 * (16 + 2 * 16) = 1536.
    expect(probe?.atlasSize).toBe('1536x1536')
    // The naive pair, kept because they are what the row is named after — but
    // they are a postscript to the two above, not the claim.
    expect(probe?.hasWebgl2).toBe(true)
    expect(probe?.lost).toBe(false)
  })

  /**
   * #3 `no fatal startup errors before game session`.
   *
   * The triage's note on this row is "全 Layer が起動時に落ちないこと = 合成の主張",
   * and that is what makes it a compose test rather than a module test: it is
   * the merge of three independently-authored Layers, plus the registration
   * Effects that acquire services, plus `composeGame`'s resolver — and no single
   * repository can run any of that.
   */
  test('#3 no fatal startup errors before the frame starts', async ({ page }) => {
    const faults = watchForFaults(page)

    await startGameSession(page)
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

    // `boot-status` is written only by `failBoot`. Empty means no path through
    // boot reported a failure — which is a stronger claim than "no exception
    // reached the console", because `composeGame` returning a Left is a
    // FAILURE THAT THROWS NOTHING.
    await expect(page.locator('#boot-status')).toBeEmpty()

    expect(faults.pageErrors).toEqual([])
    expect(faults.consoleErrors).toEqual([])
  })

  /**
   * #3b The composition actually resolved a total order — the browser twin of
   * `test/e2e/roster-frame-order.test.ts`.
   *
   * That test proves half (a) of plan.md §3.15 from a hand-transcribed manifest
   * (docs/testing.md §3.4). This proves it from the modules THAT ACTUALLY
   * LOADED, which is the one thing the transcript cannot do — §3.5 records that
   * the transcript has already been wrong once, listing six stage ids that no
   * module registered, and staying green for it.
   *
   * Eighteen stages across the composed modules. The exact ids are asserted
   * rather than the count, because a count is satisfied by any set of stages.
   */
  test('#3b the resolved stage order is the one the loaded modules declare', async ({ page }) => {
    await startGameSession(page)
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

    const order = await page.locator('#stage-order').textContent()

    // The skeleton places `gameplay:block-state-rules` after interactions,
    // and `gameplay:time-weather` after the redstone pair. `render:input` is
    // not registered: the host frame reads and ends the input itself.
    expect(order?.split(' ')).toEqual([
      'sim:physics',
      'gameplay:vehicles',
      'gameplay:interactions',
      'gameplay:block-state-rules',
      'gameplay:fire',
      'gameplay:survival-hunger',
      'gameplay:entities',
      'gameplay:ender-dragon',
      'gameplay:fluids',
      'redstone:power',
      'redstone:effects',
      'gameplay:time-weather',
      'render:camera-mirror',
      'render:chunk-sync',
      'render:post-fx',
      'render:draw',
      'ui:hud-sync',
      'ui:overlay-sync',
    ])
  })

  /**
   * #4 `game loop starts and FPS counter becomes non-zero`.
   *
   * "フレームが回る = `runFrameWith` が実際に駆動している" — the triage's own gloss,
   * and the reason the assertion is on a COUNT THAT RISES rather than on the
   * counter being non-zero once. A counter stuck at its first value satisfies
   * "non-zero" forever, and a frame loop that ran once and threw is exactly the
   * failure this is for.
   */
  test('#4 the frame loop runs and the FPS readout becomes non-zero', async ({ page }) => {
    await startGameSession(page)
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

    // mx-ui publishes after frame-supplied dt accumulates to its one-second
    // window. The source marker ensures the host is projecting that state.
    const fpsReadout = page.locator('#fps-value[data-fps-source="mx-ui-frame-dt"]')
    await expect(fpsReadout).not.toHaveText('0', { timeout: 10_000 })

    const fps = Number(await fpsReadout.textContent())
    expect(fps).toBeGreaterThan(0)

    const before = await framesDrawn(page)
    await page.waitForTimeout(1_000)
    const after = await framesDrawn(page)

    expect(after).toBeGreaterThan(before)
  })

  /**
   * #4b The transport and complete command catalog are public contracts.
   * Exact equality detects newly published commands as well as removed ones.
   */
  test('#4b the QA surface publishes the host persistence contract', async ({ page }) => {
    await startGameSession(page)
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

    const surface = await page.evaluate(
      (key) => {
        const published = (globalThis as unknown as Record<string, unknown>)[key]
        return published === undefined ? undefined : Object.keys(published as object)
      },
      QA_GLOBAL_KEY,
    )

    expect(surface?.sort()).toEqual(['dispatch'])

    const catalog = await callQa<ReadonlyArray<string>>(page, 'runtime.qaCatalog')
    expect([...catalog].sort()).toEqual([
      'render.snapshotLighting',
      'gameplay.snapshot',
      'gameplay.stickyPistonSnapshot',
      'gameplay.redstoneFixturesSnapshot',
      'gameplay.railTrackSnapshot',
      'gameplay.boatWaterSnapshot',
      'gameplay.seedChestTransferMetadata',
      'gameplay.seedChestTransferMetadataConflict',
      'gameplay.seedStaleCustomNames',
      'gameplay.setWeather',
      'gameplay.setPose',
      'gameplay.seedSmokeGroundingEncounter',
      'gameplay.setMultiplayerInvalidPose',
      'gameplay.seedCreativeBreakEncounter',
      'gameplay.seedCreativePlacementEncounter',
      'gameplay.requestMultiplayerBlockPlacement',
      'gameplay.requestMultiplayerBlockBreak',
      'gameplay.returnToCraftingTable',
      'gameplay.enterNether',
      'gameplay.enterOverworld',
      'gameplay.enterEnd',
      'gameplay.seedBedExplosionEncounter',
      'gameplay.seedBowProjectileEncounter',
      'gameplay.breakTarget',
      'gameplay.seedCraftingLog',
      'gameplay.seedCraftingTableEncounter',
      'gameplay.seedStickyPistonEncounter',
      'gameplay.seedRedstoneFixtures',
      'gameplay.pressRedstoneBranchButton',
      'gameplay.mutateObserverInput',
      'gameplay.seedRailTrackEncounter',
      'gameplay.seedBoatWaterEncounter',
      'gameplay.seedFarmingEncounter',
      'gameplay.seedFishingEncounter',
      'gameplay.seedSubmergedSwimmingEncounter',
      'gameplay.leaveSubmergedSwimmingEncounter',
      'gameplay.seedVillageTradingEncounter',
      'gameplay.grantNearestVillagerTradeInput',
      'gameplay.seedVillagerRestockPersistence',
      'gameplay.harvestFarmingCrop',
      'gameplay.seedCactusApproach',
      'gameplay.seedDuplicateLavaContact',
      'gameplay.seedLethalMixedContact',
      'gameplay.seedSafeFall',
      'gameplay.seedDamagingFall',
      'gameplay.seedLethalFall',
      'gameplay.preparePotatoEating',
      'gameplay.returnToFarmingPlot',
      'gameplay.seedPortalEncounter',
      'gameplay.seedPortalArrivalIntoSolidGround',
      'gameplay.seedPortalIgnitionEncounter',
      'gameplay.seedWoodenPickaxeProgression',
      'gameplay.seedIronArmor',
      'gameplay.damage',
      'gameplay.heal',
      'gameplay.eat',
      'gameplay.respawn',
      'gameplay.shoot',
      'gameplay.seedZombiePursuitEncounter',
      'gameplay.seedLethalZombieEncounter',
      'gameplay.seedFoodUseEncounter',
      'gameplay.seedFireChargeIgnition',
      'gameplay.seedFlintAndSteelIgnition',
      'gameplay.seedRefusedFireChargeIgnition',
      'gameplay.seedMeleeDropEncounter',
      'gameplay.seedBrewingEncounter',
      'gameplay.seedItemUpgradeEncounter',
      'gameplay.switchItemUpgradeStationToAnvil',
      'gameplay.seedEndEyeCrafting',
      'gameplay.forceNextEyeOfEnderDrop',
      'gameplay.forceNextEyeOfEnderBreak',
      'gameplay.spawnFullHealthEnderman',
      'gameplay.spawnFullHealthBlaze',
      'gameplay.targetNearestHostile',
      'gameplay.targetNearestDroppedItem',
      'gameplay.targetNearestStrongholdFrame',
      'gameplay.seedEndPortalFinalFrame',
      'gameplay.targetCompletedEndPortal',
      'gameplay.seedEndDragonFinalHit',
      'gameplay.targetEndDragon',
      'gameplay.targetEndExitPortal',
      'persistence.flush',
      'audio.report',
      'audio.snapshot',
      'lifecycle.stop',
      'runtime.qaCatalog',
    ].sort())
  })

  test('#4c audio QA exposes the camera-derived listener orientation', async ({ page }) => {
    await startGameSession(page)
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

    const snapshots = await page.evaluate(async () => {
      const transport = window.__NERIMA_GAMES_QA__
      if (transport === undefined) throw new Error('missing QA transport')
      const [audio, gameplay] = await Promise.all([
        transport.dispatch('audio', 'snapshot', null),
        transport.dispatch('gameplay', 'snapshot', null),
      ])
      if (audio._tag === 'Failure') throw new Error(`QA audio.snapshot failed: ${JSON.stringify(audio.error)}`)
      if (gameplay._tag === 'Failure') throw new Error(`QA gameplay.snapshot failed: ${JSON.stringify(gameplay.error)}`)
      return { audio: audio.value, gameplay: gameplay.value }
    }) as {
      readonly audio: {
        readonly listener: { readonly x: number; readonly y: number; readonly z: number }
        readonly listenerForward: { readonly x: number; readonly y: number; readonly z: number }
      }
      readonly gameplay: {
        readonly pose: {
          readonly feetPosition: { readonly x: number; readonly y: number; readonly z: number }
        }
      }
    }

    expect(snapshots.audio.listener).toEqual(snapshots.gameplay.pose.feetPosition)
    expect(snapshots.audio.listenerForward.x).toBeCloseTo(0)
    expect(snapshots.audio.listenerForward.y).toBe(0)
    expect(snapshots.audio.listenerForward.z).toBeCloseTo(-1)
  })

  /**
   * #7 `no fatal startup errors during session`.
   *
   * The same claim as #3 held over TIME, and the difference is the point: #3
   * catches a Layer that fails to build, #7 catches a stage that defects on
   * frame 400. `apps/web/main.ts` stops the loop on a defect and writes
   * `data-mc-compose-boot="failed"`, so a defect is observable rather than
   * merely loud — a frame that throws sixty times a second buries its own first
   * occurrence.
   */
  test('#7 no fatal errors during a sustained session', async ({ page }) => {
    const faults = watchForFaults(page)

    await startGameSession(page)
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

    await page.waitForTimeout(5_000)

    expect(await bootState(page)).toBe('running')
    expect(faults.pageErrors).toEqual([])
    expect(faults.consoleErrors).toEqual([])

    // Still advancing at the end of the window, not merely un-crashed.
    const before = await framesDrawn(page)
    await page.waitForTimeout(500)
    expect(await framesDrawn(page)).toBeGreaterThan(before)
  })

  /**
   * mx-ui mounted into the page it was handed.
   *
   * The browser half of `mx-ui/test/screen-mount.test.ts`. That test proves
   * mounting against `test/fake-dom.ts`; this proves the same call works
   * against a real `Document` — which is the claim `mx-ui`'s
   * `application/dom-surface.ts` header makes and calls "checked by CI rather
   * than by a comment": that `Document` and `HTMLElement` satisfy its types
   * WITHOUT A CAST, and `apps/web/main.ts` passes `document` straight in.
   */
  test('mx-ui screens mount into the host-supplied parent', async ({ page }) => {
    await startGameSession(page)
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

    await expect(page.locator('#hud-root [data-mx-ui="hud"]')).toHaveCount(1)
    await expect(page.locator('#hud-root [data-mx-ui="crosshair"]')).toHaveCount(1)

    // The HUD projected the spawn snapshot: ten hearts and ten shanks. Reading
    // the icon rows rather than a screenshot, because the claim is that the
    // view model reached the DOM, not that it looks a particular way.
    await expect(page.locator('[data-mx-ui="vitals"] [data-mx-ui="icon"]')).toHaveCount(20)
    await expect(page.locator('[data-mx-ui="vitals"] [data-icon="heart"]')).toHaveCount(10)
    await expect(page.locator('[data-mx-ui="vitals"] [data-icon="shank"]')).toHaveCount(10)
  })
})

test('published browser lifecycle owns RAF and tears the QA surface down', async ({ page }) => {
  await startGameSession(page)
  await expect.poll(() => framesDrawn(page)).toBeGreaterThan(1)

  await callQa(page, 'lifecycle.stop')

  await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'stopped')
  const stoppedAt = await framesDrawn(page)
  await page.waitForTimeout(250)
  expect(await framesDrawn(page)).toBe(stoppedAt)
  expect(await page.evaluate((key) => key in globalThis, QA_GLOBAL_KEY)).toBe(false)
})

test.describe('the composed game has a world in it', () => {
  test('#5 chunk geometry reaches the renderer, and the source is declared', async ({ page }) => {
    // The claim #1 could not make. #1 asks whether a WebGL2 context exists;
    // this asks whether anything is IN it. Until `setChunk` had a caller the
    // two were indistinguishable from this page — a context on an empty scene
    // and a context on a world both clear to sky blue.
    await startGameSession(page)
    await expect(page.locator('body')).toHaveAttribute('data-mc-compose-boot', 'running')

    const canvas = page.locator('#game-canvas')

    // DECLARED, not inferred. A static fixture cannot satisfy this check.
    await expect(canvas).toHaveAttribute('data-world-source', 'generated')

    const meshed = Number(await canvas.getAttribute('data-chunks-meshed'))
    expect(meshed).toBeGreaterThan(0)
  })

  test('#6 the composed frame draws the world, not just the sky', async ({ page }) => {
    await startGameSession(page)
    await expect(page.locator('#game-canvas')).toHaveAttribute('data-world-source', 'generated')

    // Sampled INSIDE the page and in the same task as a draw: the renderer runs
    // with `preserveDrawingBuffer: false`, so a readPixels from a later task
    // sees a cleared buffer and would report the sky no matter what was drawn.
    const drawn = await page.evaluate(async () => {
      const canvas = document.getElementById('game-canvas') as HTMLCanvasElement
      const gl = canvas.getContext('webgl2')
      if (gl === null) return -1
      return await new Promise<number>((resolve) => {
        requestAnimationFrame(() => {
          const pixels = new Uint8Array(canvas.width * canvas.height * 4)
          gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, pixels)
          // 0x87ceeb, the clear colour, with a tolerance for the float->byte round.
          let nonSky = 0
          for (let at = 0; at < pixels.length; at += 4) {
            const r = pixels[at] ?? 0
            const g = pixels[at + 1] ?? 0
            const b = pixels[at + 2] ?? 0
            if (Math.abs(r - 135) > 2 || Math.abs(g - 206) > 2 || Math.abs(b - 235) > 2) {
              nonSky += 1
            }
          }
          resolve(nonSky)
        })
      })
    })

    expect(drawn).toBeGreaterThan(1_000)

    // The artefact a human looks at. Not compared to a baseline: SwiftShader's
    // rasterisation is not a real driver's, and the scalar above is the claim.
    await page.screenshot({ path: 'test-results/composed-game.png' })
  })
})

test.describe('the player', () => {
  test('#8 falls onto the terrain and is stopped by it', async ({ page }) => {
    // THE ASSERTION THAT SEPARATES "a world is drawn" FROM "a world can be
    // stood on". Before collision, a player either hung in the air or fell
    // forever; neither is visible in a screenshot of the first frame.
    await startGameSession(page)
    await expect(page.locator('#game-canvas')).toHaveAttribute('data-world-source', 'generated')
    await settleOnSmokeTerrain(page)

    const feet = await page.locator('#game-canvas').getAttribute('data-player-feet')
    const y = Number(feet?.split(',')[1])

    // Standing ON the terrain, not inside it and not below the world.
    expect(Number.isFinite(y)).toBe(true)
    expect(y).toBeGreaterThan(0)
  })

  test('#9 holding W moves the player, and the ground still holds', async ({ page }) => {
    await startGameSession(page)
    await settleOnSmokeTerrain(page)

    const before = await page.locator('#game-canvas').getAttribute('data-player-feet')

    await page.locator('#game-canvas').click()
    await page.keyboard.down('KeyW')
    await page.waitForTimeout(700)
    await page.keyboard.up('KeyW')

    const after = await page.locator('#game-canvas').getAttribute('data-player-feet')

    // Moved...
    expect(after).not.toBe(before)

    // ...and did not fall through the floor doing it. A resolver that only ran
    // on the Y axis would pass the first assertion and fail this one the moment
    // the player walked off the block they spawned on.
    expect(await page.locator('#game-canvas').getAttribute('data-player-grounded')).toBe('true')

    await page.screenshot({ path: 'test-results/playable.png' })
    console.log(`feet before ${String(before)} -> after ${String(after)}`)
  })
})

/**
 * #10 — BREAKING IS NOT TESTED HERE, AND THE REASON IS RECORDED UPSTREAM.
 *
 * The wiring exists: a left click is `attack`, `attack` calls
 * `requestTargetedBlockBreak`, `gameplay:interactions` drains the inbox and writes AIR,
 * and the collision predicate reads that same store. What cannot happen in this
 * runner is the CLICK: mc-render's `InputService` treats a click as a game
 * action only while the pointer is LOCKED — the closed-world predicate that
 * stops a HUD click stealing the pointer — and plan.md §3.10 records that
 * Playwright on SwiftShader cannot do pointer lock at all. mc-render's
 * `apps/preview-render` exists because of the same limit.
 *
 * So the loop is tested one layer down, where it is reachable:
 * `mx-gameplay/test/break-loop.test.ts` resolves the first visible block and
 * enqueues a break through the same public door this host calls, runs the real
 * stage against the real store, and asserts the block is gone.
 *
 * A test that clicked and asserted nothing changed would be worse than this
 * comment, and a test that reached past the lock machine to fake the event
 * would be asserting about a build nobody runs.
 */

test.describe('sustained play', () => {
  test('#11 chunks stream in and out as the player walks', async ({ page }) => {
    // THE DIFFERENCE BETWEEN A DEMO AND A WORLD. A boot-time load of everything
    // passes every earlier test in this file and is the wrong shape: it bounds
    // the world by what fits in memory at once and never releases anything.
    // What this asserts is `syncWorld`'s ADD and its REMOVE.
    await startGameSession(page)
    await settleOnSmokeTerrain(page)

    const residentAtSpawn = Number(
      await page.locator('#game-canvas').getAttribute('data-chunks-meshed'),
    )
    expect(residentAtSpawn).toBeGreaterThan(0)

    await page.locator('#game-canvas').click()
    await page.keyboard.down('KeyW')
    try {
      // More than the first fill: anything counted here loaded because the
      // player moved — movement and the streaming it triggers are both
      // simulated-frame-gated, not instant — see waitForSimulationProgress.
      await waitForSimulationProgress(
        page,
        () => page.locator('#game-canvas').evaluate((element) => ({
          frames: Number(document.body.getAttribute('data-frames')),
          value: Number(element.getAttribute('data-chunks-streamed-in')),
        })),
        (value) => value > residentAtSpawn,
        { description: 'chunks stream in as the player walks' },
      )

      // And the other half — the one that catches a renderer that only ever adds,
      // which looks correct on screen and grows without bound.
      await waitForSimulationProgress(
        page,
        () => page.locator('#game-canvas').evaluate((element) => ({
          frames: Number(document.body.getAttribute('data-frames')),
          value: Number(element.getAttribute('data-chunks-dropped')),
        })),
        (value) => value > 0,
        { description: 'chunks drop as the player walks away' },
      )
    } finally {
      await page.keyboard.up('KeyW')
    }
  })

  test('#12 a sustained session stays healthy: frames advance, no defects, still standing', async ({
    context,
    page,
  }, testInfo) => {
    // Not "does it boot" but "does it keep going". A frame loop that throws on
    // frame 200, a resolver that drifts the player into the floor, or a stream
    // that leaks until it stalls all pass a first-frame assertion.
    const fatal: Array<string> = []
    page.on('console', (message) => {
      if (message.type() === 'error') {
        fatal.push(message.text())
      }
    })
    page.on('pageerror', (error) => fatal.push(String(error)))

    await page.addInitScript(() => {
      const entries: Array<{ startTime: number; duration: number }> = []
      const observer = new PerformanceObserver((list) => {
        entries.push(...list.getEntries().map(({ startTime, duration }) => ({ startTime, duration })))
      })
      observer.observe({ type: 'longtask', buffered: true })
      ;(window as unknown as Record<string, unknown>).__smokeLongTasks = { entries, observer }
    })

    await startGameSession(page)
    await settleOnSmokeTerrain(page)

    const framesAtStart = Number(await page.locator('body').getAttribute('data-frames'))

    let profiler: Awaited<ReturnType<typeof context.newCDPSession>> | undefined
    try {
      profiler = await context.newCDPSession(page)
      await profiler.send('Profiler.enable')
      await profiler.send('Profiler.start')
    } catch (error) {
      console.log(`CPU profile start failed: ${String(error)}`)
    }
    let walkStart: number | undefined
    try {
      walkStart = await page.evaluate(() => performance.now())
    } catch (error) {
      console.log(`Walk start timestamp failed: ${String(error)}`)
    }

    // Walk, turn, walk back. Enough frames that a per-frame leak or a drift
    // would show.
    let framesAtEnd: number
    try {
      await page.locator('#game-canvas').click()
      await page.keyboard.down('KeyW')
      await page.waitForTimeout(2_000)
      await page.keyboard.up('KeyW')
      await page.keyboard.down('KeyD')
      await page.waitForTimeout(1_500)
      await page.keyboard.up('KeyD')
      await page.keyboard.down('KeyS')
      await page.waitForTimeout(2_000)
      await page.keyboard.up('KeyS')
      framesAtEnd = Number(await page.locator('body').getAttribute('data-frames'))
    } finally {
      let walkEnd: number | undefined
      try {
        walkEnd = await page.evaluate(() => performance.now())
      } catch (error) {
        console.log(`Walk end timestamp failed: ${String(error)}`)
      }
      if (profiler !== undefined) {
        try {
          const { profile } = await profiler.send('Profiler.stop')
          const path = testInfo.outputPath('sustained-play.cpuprofile')
          await writeFile(path, JSON.stringify(profile))
          await testInfo.attach('sustained-play.cpuprofile', {
            path,
            contentType: 'application/json',
          })
        } catch (error) {
          console.log(`CPU profile collection failed: ${String(error)}`)
        }
        await profiler.detach().catch((error: unknown) => console.log(`Profiler detach failed: ${String(error)}`))
      }
      try {
        const longTasks = await page.evaluate(() => {
          const { entries, observer } = (window as unknown as Record<string, unknown>).__smokeLongTasks as {
            entries: Array<{ startTime: number; duration: number }>
            observer: PerformanceObserver
          }
          entries.push(...observer.takeRecords().map(({ startTime, duration }) => ({ startTime, duration })))
          observer.disconnect()
          return { timeOrigin: performance.timeOrigin, entries }
        })
        const diagnostic = { ...longTasks, walkStart, walkEnd }
        console.log(`Sustained play long tasks: ${JSON.stringify(diagnostic)}`)
        const path = testInfo.outputPath('sustained-play-longtasks.json')
        await writeFile(path, JSON.stringify(diagnostic))
        await testInfo.attach('sustained-play-longtasks.json', {
          path,
          contentType: 'application/json',
        })
      } catch (error) {
        console.log(`Long task collection failed: ${String(error)}`)
      }
    }

    // The loop never stopped. `boot` replaces the body attribute on a defect,
    // so a stalled loop shows here as a count that stopped rising.
    //
    // +100 predates this repository's accepted SwiftShader floor
    // (performance-budget.e2e.ts's `MINIMUM_AVERAGE_FPS = 8`) and implicitly
    // demanded ~18 fps over the 5.5s walk above (100 / 5.5s) — a second gate
    // asserting a stricter floor than the one this org has already accepted.
    // 30 is below the 8 fps floor's own 5.5s allowance (8 * 5.5 ≈ 44 frames),
    // leaving margin, while still proving the loop advanced well past a
    // single tick.
    expect(framesAtEnd).toBeGreaterThan(framesAtStart + 30)
    expect(await page.locator('body').getAttribute('data-mc-compose-boot')).toBe('running')

    // Still standing on the world after all of it — not sunk into it, not
    // fallen out of it.
    expect(await page.locator('#game-canvas').getAttribute('data-player-grounded')).toBe('true')
    const feetY = Number(
      (await page.locator('#game-canvas').getAttribute('data-player-feet'))?.split(',')[1],
    )
    expect(feetY).toBeGreaterThan(0)

    expect(fatal).toStrictEqual([])

    await page.screenshot({ path: 'test-results/sustained.png' })
  })
})

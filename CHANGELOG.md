# @nerima-games/mc-host-web

## 0.2.1

### Patch Changes

- Decide whether a lost pointer lock may pause from the already-loaded vitals, so losing the lock while a frame holds the world commit no longer throws `AsyncFiberError`.

## 0.2.0

### Minor Changes

- Add a render distance setting and size the chunk store for the maximum distance.

- Add language, UI scale, color vision, three-state motion and FPS settings. Update the title and canvas label, hide the temporary multiplayer form, expose stage order on the body, and add arrow-key navigation for inventory and upgrade screens. Update browser tests for Japanese defaults.

### Patch Changes

- Expose the current music scene through the read-only audio QA surface.

- Wire optional bonus chest generation into new single-player worlds.

- Leave catalog cases marked outside the yardstick out of the `catalog/*` denominators and name them in the check.

- Accept T0 performance records in the catalog aggregator, and take the performance cases from them alone.

- Press F3 in a game session to show or hide a debug overlay with the camera position, chunk, dimension, world time, loaded chunk count and frame rate. The overlay updates once per frame while it is shown.

- Add a debug overlay runtime that displays camera coordinates, facing, chunk coordinates, frame time, and FPS. Show unavailable readings explicitly and return typed failures for invalid input.

- Generate the Nether with its own terrain generator. A saved session is migrated once, to format 20: Nether and End chunks that were never edited and hold no saved state are rebuilt, a player standing in one is moved to safe ground, and mobs in them are removed. The previous revision is kept as the session's checkpoint, which lasts until the next save. Opening a session in multiplayer does not migrate it.

- Add `itemUse.ignitedBlock` to the QA gameplay snapshot: when a fire charge or flint and steel starts a fire, the block ID in that cell as the result arrives, or `null` if the cell cannot be read. Other item uses omit the field. Natural fire burns out within 8 ticks, so a later world read can miss it.
  
  Add the QA operations `gameplay.enterCraftingRefuge`, which moves the player to a platform out of ground-mob reach, and `gameplay.leaveCraftingRefuge`, which returns them and removes nearby natural hostiles.

- Wait for furnace cook progress and the smelted output in the e2e progression test instead of a fuel label the simulation clears in the same frame, and bound those waits by the remaining test budget so they report their own timeout diagnostics.

- Clear the multiplayer e2e fixture cells that generated seed-0 terrain now makes solid, so placement and boat scenarios start from open space.

- Move the cursor to the canvas before faking pointer lock in the e2e suite, so the next click's cursor jump is not read as camera movement.

- Eat any food by holding the use button, plant a potato only on farmland, and report the attacker's motion so a falling melee hit deals 1.5 times the damage.

- Load the End exit portal chunks before writing the portal after the dragon is defeated.

- Make the fall-damage landing clock checks tick-based and tolerant of multi-frame polls, so a legitimate catch-up no longer fails on floating-point rounding or the regeneration timer wrapping.

- Add a fixed-step frame loop that runs 20 Hz simulation ticks independently of the render frame rate. It runs at most ten ticks per frame, discards the excess after a long stall, applies each edge input to one tick and held input to every tick, and exposes the interpolation fraction for rendering.

- Stop passing pointer movement to fixed-step ticks, carried or per tick, because the frame turns the camera once from its own input reading.

- Move the once-per-frame display work (weather display, projectile HUD, entity sync, player UI, crosshair, captions, frame counter and debug overlay) out of the simulation tick into a new frame presentation step.

- The furnace screen now accepts every input and fuel that the package smelting tables define, instead of only raw iron and coal.

- Pay smelting experience when furnace output is taken out or the furnace holding it is broken.

- Prepare the web build for GitHub Pages: persist under the `tsumiki-lands` storage namespace (IndexedDB database and localStorage keys, so saves from earlier development builds are no longer read), navigate with relative URLs, serve under a configurable base path, ship a Content-Security-Policy meta, `404.html` and `.nojekyll`, and add a `v*` tag deploy workflow that keeps the previous two versions' assets and checks size limits.

- Place the goal panel clear of the HUD, the control guide, the crosshair and the touch buttons.

- Show the next goal and its steps in the HUD.

- Add the read-only `gameplay.autopilotObservation` QA operation for the journey driver.

- Add the J10 to J12 journey sections and let the autopilot place a block against any visible neighbouring face.

- Add performance QA heap observations and a debug teleport with a fixed initial camera pose.

- The session persistence status reads `saved` only when the saved generation covers every change made to the session, not when a flush that started before the latest change finishes. Changes that happen on every frame (movement, view, hunger exhaustion, furnace and brewing progress) are still autosaved but do not hold the status at `dirty`.

- Show the compass, clock, map or spyglass you are holding in the first-person view.

- Connect held tool screen presentation and map surface colors in the browser host.
  Pass reach and obstruction to bed sleep decisions, using the interaction ray to establish reach.

- Enable spyglass use, map creation and exploration, and animal following with held food.

- Move host startup and frame operations into their entrypoint modules.

- Move host input and dialog state into their owning modules.

- Pin `@nerima-games/mc-meshing` to 0.7.2.

- Pin `@nerima-games/mc-meshing` to 0.7.3, so a chunk containing an end crystal no longer stops the preview session.

- Update `@nerima-games/mc-save` to 0.9.1.

- Move respawn and save state into their owning modules and separate host startup responsibilities.

- Move host startup and frame setup into entrypoints and share dialog and input state across contexts.

- Name the HUD health and hunger rows with their current values for assistive technology.

- Bind the gamepad right trigger to attack and the left trigger to use, and unbind X and Y so each action has one input source.

- Pass the HUD presentation (time of day, coordinates, status effect categories, death cause) and the item display language to mx-ui, pulse the crosshair when a melee hit lands, and send a refused canvas pointer-lock click into the Esc cooldown. The flush stop hook is built only in the screens-debug build.

- Track the pointer lock as a PointerState machine, show the localized relock-failed message during the Esc cooldown, and expose `pointer.state` plus the `screens.debug` `setPointerState` and `holdFlush` operations.

- Carry the state-changing QA command count into the transport that replaces the boot-time one, and drop pointer movement, native clicks, and touch look deltas that piled up while a capture freeze held the frame loop.

- Generate the world from the multiplayer server's seed. When it differs from the saved world's seed, the saved chunks are not read and saving is suspended, so the saved world is not overwritten.

- Play the block break, item pickup and melee hit sounds, and draw sound captions with mx-ui's caption view.

- Play the block break, pickup, wither hit and ender dragon hit sounds in multiplayer, and the mob death sound in single-player.

- Add world export: one playable revision of a world as `<name>-<date>.zip`, built from the in-memory state or a stored session. The save indicator offers it after a failed save. Add fflate for the zip archive.

- Press F5 to cycle the camera between first person, behind the player, and in front of the player. In single-player you can also sneak (Shift), fly in Creative by double-tapping jump (Space), and drop the held item with Q (Control+Q drops the whole stack).
  
  Known limit: if contact, an explosion, or starvation kills you, the items you drop lose their custom names and enchantments.

- Items that do not fit in a full inventory when you mine or harvest now drop in the world instead of disappearing.

- Add QA operations that move the player to a column and read the loaded chunks' blocks and biomes.

- Update mc-compose to 0.4.0 and remove overrides for dependencies it now pins to the host versions.

- Update mc-render to 0.14.1, which fixes the time uniform of the translucent block shader.

- Update mc-render to 0.15.0. Each simulation tick now reads held keys and key presses from the frame's single input reading, so a key pressed or released while a frame runs is neither lost nor seen differently by the ticks of one frame.

- Update mc-render to 0.16.0.

- Update mc-render to 0.20.0.

- Update mc-sim to 0.12.0 and mc-worldgen to 0.9.2, and resolve a single copy of each across all dependencies. mc-worldgen 0.9.2 recalculates lighting after block-state changes.

- Update `@nerima-games/mc-sim` to 0.15.0 and pass the `crafting_table` station when previewing or crafting on the 3x3 grid, so station-tagged recipes such as the wooden pickaxe match. The 2x2 player grid passes no station.

- Update to mc-worldgen 0.13.0 and mc-kernel 0.20.0. Newly generated terrain changes: lava pools, gravel blobs and a stronghold corridor chest appear, while saved chunks load unchanged. Loading a saved chunk now keeps its structure ids and markers, which were dropped before.

- Update mc-worldgen to 0.9.3, which memoizes the validation that converts a chunk into its stored form, and keep resolving a single copy across all dependencies.

- Name the selected hotbar slot as the `toolLocation` of every melee attack request, so mx-gameplay applies the held weapon's damage and enchantments and wears it in the hit's commit instead of the host. Each singleplayer tick now drops the enchantment and custom-name records of inventory slots that gameplay emptied, such as a broken weapon's slot.

- Prevent clicks on the multiplayer chat send button from triggering an in-game attack.

- Update mx-gameplay to 0.13.0 and mc-audio to 0.7.0. Endermen now become hostile after the player stares at them. Enchantment levels from the multiplayer server and from anvil results are validated before they reach the inventory, and an invalid level is reported instead of stored. Sound and music playback is unchanged, because the game never used the sound data mc-audio removed.

- Update mx-gameplay to 0.15.0 and prevent fire contact damage from being applied twice.

- Update mx-gameplay to 0.16.0.

- Update mx-gameplay to 0.21.0: nights now run from dusk to dawn, and opening a crafting table completes its goal step.

- Update mx-gameplay to 0.12.0 and connect its block-state rules to the world commit path, so doors and stairs keep their placement state, crops show their growth stage, and saplings grow. Block-state rule failures are reported in the console.

- Override ws to 8.23.1 because @nerima-games/mc-server pins it to 8.22.0, which GHSA-37g9-w4hg-h9qr affects. Remove the override once the upstream package declares ws 8.23.0 or later.

- Separate camera rotation from simulation ticks so pointer, touch, and gamepad look can be applied once per frame. Use frame elapsed time for gamepad turning.

- Require the browser smoke test to pass before deploying the Pages build.

- Pause synchronously when Escape opens the pause menu so the overlay is never visible before the session is paused. A Save and Quit click immediately after Escape is now handled instead of dropped, and Options opens the settings dialog without waiting for a frame.

- Measure `perf/R4` in `scripts/perf/measure.ts`: after each R1/R2 window, move 200 blocks around a square and time each move until the destination has rendered.

- Derive the four performance measurement conditions from observations of the running build, add the read-only `perf.columns` QA operation, wait for the render ring before the measured window, and launch the measurement browser muted. The `--adapter` option of `scripts/perf/measure.ts` is gone, and the measured build must be `vite build --mode perf-debug`.

- Add the two-hour soak scenario for perf/R5 and perf/R6 (`measure.ts --scenario soak`) and `scripts/perf/merge.ts`, which combines the frame runs of one night with up to five soak runs.

- Enable the HUD Respawn button by passing `onRespawn` to the mx-ui HUD view, and stop applying armour twice to damage the gameplay stages already handled. Hostile contact and explosion damage is subtracted from the vitals by the entities stage, so the host now only plays the hurt cue for it. Fire contact damage arrives armour-reduced and armour-worn but not subtracted, so the host subtracts it without reducing or wearing it again. Damage the host raises itself is still reduced and worn once.

- Show a quick controls guide on the title screen and in sessions until the player dismisses it, with a Controls button to reopen it. The pause menu now uses the mx-ui view: losing pointer lock pauses the game, Back to Game recaptures the pointer, and failed resumes or saves stay paused with a retryable message.

- Restore the H4b player UI runtime integration test.

- Restore the player's pre-frame pose and dimension when portal world writes fail, keeping the coordinator owner and player view consistent.

- Record pressure plate contact and lamp state in the same tick for browser tests.

- Prevent a single mouse click from being accepted twice across frames.

- Add the `runtime.qaCatalog` QA operation, which lists every fully qualified operation name in the composed QA registry, including module registrations and itself.
  
  Add the `gameplay.seedVillagerRestockPersistence` QA fixture. It advances a zero villager restock clock by one second through the villager-trades owner coordinator, marks the session dirty without flushing, and fails with `QaVillagerRestockNotFresh` when the clock has already advanced.

- Align the QA fixtures with the current mx-gameplay and mc-worldgen rules. `gameplay.seedZombiePursuitEncounter` and `gameplay.seedLethalZombieEncounter` report the nearest spawn distance the hostile spawn rule accepts, `gameplay.spawnFullHealthEnderman` and `gameplay.spawnFullHealthBlaze` replace both fixture hostile kinds, and `gameplay.seedVillageTradingEncounter` finds the village by siting region instead of probing every chunk.

- Drain queued QA operations without waiting for the next frame while preserving frame exclusion and write order.

- The QA full-health hostile fixture now clears naturally spawned hostiles both at the encounter spawn point and at the mob `targetNearestHostile` teleports the player to, so a natural creeper cannot kill the player and discard the drops an encounter just produced during the end-journey E2E.

- Queue brewing actions and present their correlated stage results without consuming inventory twice.
  
  Provide the gameplay event bus required by bottle collection and drinking, report correlated unsupported requests, and keep bottles in the stand while brewing is in progress.
  
  As a stopgap until the server protocol carries the complete three-bottle state, disable multiplayer brewing commands and show an explicit unsupported status; multiplayer brewing synchronization is unavailable.

- The Save and Quit measurement now changes 500 chunks in the running game before the press, through perf-debug-only operations, instead of timing a world with nothing unsaved.

- Judge `t1/R-08` on the T0 machine: Save and Quit in a world of 500 changed chunks takes at most 3 seconds, and `scripts/perf/measure-save-quit.ts` measures it.

- Expose a read-only count of state-changing QA commands for real-input tests.

- A floor redstone torch no longer powers the block it stands on, so a lamp or door there stays off. The torch now also turns off when the redstone part it stands on, such as a lamp, is powered; a powered plain block does not turn it off yet.

- Observers pulse when the block they watch changes. The host reports each observer's watched block to the redstone runtime, which samples that block itself instead of relying on the host-supplied active state.

- Schedule session saves when redstone containers move items.

- Render other players with mc-render's `player` model and primed TNT with its `tnt` model. The previous `remote_player` and `primed_tnt` kinds are absent from the entity model catalog of mc-render 0.15, so mc-render discarded both as unsupported entity models. The survival authority e2e fixture also uses a catalog kind now.

- Run the simulation at a fixed 20 ticks per second and draw once per animation frame. Before, the world advanced 40 ticks per second at any frame rate of 20 fps or more, and nothing drew between ticks. The view turns once per frame, even on a frame that runs no tick.

- Keep the bed respawn point when dying while the bed's chunk is not loaded.
  
  In multiplayer, drop it when another player removes the bed.

- Respawn at the overworld spawn when dying after reloading a world saved in the Nether or the End.

- Add screen capture, baseline comparison and approval checks.

- Bundle DotGothic16, Noto Sans JP (400 and 700) and JetBrains Mono (400 and 600) as subsetted WOFF2 files served from the site. Noto Sans JP is split into four unicode-range parts and loads only the parts a screen uses.

- Split the screen capture catalog into lane files, add an optional capture root per screen, and switch the capture language through the screens debug namespace.

- Update mx-ui to 0.16.0 and keep the debug overlay hints the host shows.

- Browser tests press the S04 start button when a session offers it.

- The multiplayer join form offers the player id of the last join again, so a returning player keeps their inventory and position.

- Drowning damage is reported with the `drowning` cause instead of `generic`. The Protection enchantment now reduces it (with Protection III on an iron chestplate, 2 damage becomes 1.76), and in single player the death screen for drowning names drowning instead of an unknown cause.

- `T` opens mx-ui's chat overlay (also in single player). In multiplayer, holding `Tab` while the game has the pointer lists the players, a slow connection shows a warning, and a lost or silent server opens the reconnect dialog. The old chat form is gone.

- Touch controls no longer sit on top of the sleep, ending and disconnect screens, and multiplayer no longer draws an empty chat log as a dark bar.

- Show mx-ui's sleep overlay: five seconds to morning with a wake button and Escape, the reason when a bed is refused, and a first warning before an out-of-overworld bed explodes. A bed now sets the respawn point by day too. Portal travel shows the wait in the portal, then a loading screen with chunk progress while the simulation stands still. The first return through the End's exit portal shows the ending with play time, days, blocks mined and deaths, which the single-player save now keeps.

- Update mx-ui to 0.15.0 and show its crafting table and brewing stand screens. Move the in-game Controls button further down the screen, clear of the HUD's top rows, so it no longer covers the first hotbar slot, and label the Controls button and the oxygen reading in the selected language.

- The save failure notice names when the world was last saved and reports a storage permission refusal as its cause.
  F3 now describes the aimed block: its name, break time, whether it drops and which tool it needs, and the state the host keeps for it.
  The F3 text is shown on screen; it was laid out below the game canvas.

- Yield to the event loop before encoding each chunk of a session save, so a save no longer holds the main thread for the whole encode and rendered frames keep arriving.

- Serve the nine music tracks, credits and license from the installed mc-audio package and play them on the title screen and in game sessions.

- Add debug controls for freezing capture frames and holding loading stages.

- Add screen state setup commands to debug builds. Release behavior is unchanged.

- Say why a world cannot be opened on the title screen, show a notice when a world opens from its checkpoint, and name each failed write when Save and Quit fails.

- Keep a checkpoint of the previous healthy session revision on every save, and stop a save before it overwrites anything when the checkpoint cannot be written.
  
  Refuse to open or overwrite a session written by a newer build or by an older build without a migration, reporting it as a typed failure. Open the checkpoint when the latest save cannot be read, and provide player-facing messages for save and open failures.

- Let clicks and drags pass through slot tooltips so a focused slot no longer blocks the slot below it.

- Move the host entry point's music, rendering, settings, workstation screen, redstone state and portal travel wiring into their own modules so `main.ts` only assembles and calls them. Game behavior is unchanged.

- Move host session wiring into entrypoint modules while preserving runtime behavior.

- Stabilize the survival combat E2E fixtures for mining and hostile drops.

- Prepare the host save indicator migration and remove the unrelated settings save indicator.

- Persist map ledgers and world spawn with the session and migrate older saves.

- Update mc-kernel, mc-render, mc-sim, mx-gameplay, and mx-ui, and use block blast resistance for world explosions. Override mc-kernel, mc-render, and mx-gameplay to resolve one version across the integration branch; remove those overrides once downstream packages use the updated versions. Override mc-meshing and mx-ui with versions whose exhaustive block and item tables cover the additions in mc-kernel; remove these overrides when mc-render and mc-compose respectively depend on the updated versions.

- Point to where the player fell while the dropped items remain, and expose the `ui.visibleText` and `gameplay.spawn.allowedAt` read-only QA observations.

- Play rain and thunder at the mc-audio cue gains, loop the bundled rain recording, and keep the UX 11 walk outside the creeper's fuse range.

- Normalize vehicle yaw into [-π, π] before passing it to the render DTO.

- Update the Vite development dependency to patched version 8.3.8 and resolve the vulnerable transitive semver dependency.

- Walk at the reference speed of 4.317 m/s instead of 4.3 m/s.

- Add generic world setup commands to debug builds.

## 0.1.0

### Minor Changes

- Move the browser host and its browser tests into this package.

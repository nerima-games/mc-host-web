# smoke #12 frame shortfall: registration (written before any run of this branch)

Metric: `data-frames` gained over the test's own action sequence (W 2 s, D 1.5 s, S 2 s), and
frames per second over the same span. Each trial is a fresh browser with the Playwright launch flags.
Arms run interleaved in rotated order inside one job, so every arm sees the same machine.

| arm | change | question |
|---|---|---|
| base, base2 | none (A/A) | noise |
| noaa | getContext gets antialias: false | does MSAA matter on the runner |
| nodraw | WebGL draw calls are dropped | upper bound of all rasterisation savings |
| small | 320x180 viewport | cost that scales with pixels |
| settled | the same walk starts 20 s after grounding | is the window slow only because it overlaps start-up work |
| idle | same waits, no keys | does walking cost frames |
| before150 | build of 72593565 (mc-sim 0.16.0, mx-gameplay 0.16.0) | did #150 slow the window |
| at150 | build of b194c656 (mc-sim 0.18.0, mx-gameplay 0.17.0) | same, isolating #150 from later commits |
| prof, profbefore150 | base / before150 plus CDP CPU profile and GL timing (excluded from comparisons) | attribution |

Predictions and falsifiers
1. base on Azure gains 8-24 frames. If base gains more than 30 in most trials the driver does not
   reproduce the failure and no arm may be interpreted.
2. If start-up work is the cause, settled gains more than 30 and at least twice base. If settled is
   within the base/base2 spread, start-up overlap is refuted.
3. If rasterisation is the cause, nodraw gains more than 30 and small moves the same way. If nodraw
   stays within the spread, rasterisation is refuted.
4. If the main thread is short of CPU, its schedstat run-queue wait is a large share of the window. If
   it is mostly blocked (neither running nor queued), it waits for the GPU process instead.
5. CI history on Azure passes the first attempt 7/12 with mc-sim 0.16.0 and 18/130 with 0.18.0. If #150
   is the cause, before150 exceeds both at150 and base. If before150 is within the spread, the history
   difference came from the runners of those days, not from the product.

An arm differs from base when the 95% bootstrap interval of the mean difference against pooled
base+base2 excludes 0.

# Second stage (registered after run 51231919878, before its own run)

Seen in stage one: the driver reproduces the failure (Azure base gains more than 30 frames in 1 of 12 trials);
starting 20 s later does not help; the rAF callback is 4% of the Azure window because Effect yields the frame
fiber through setTimeout(0) every 2048 operations and later rAF callbacks are skipped while it is unfinished;
the renderer compositor thread and the browser main thread each use about 0.75 core in every arm.

| arm | change | question |
|---|---|---|
| base, base2 | none | noise |
| noyield | setImmediate shim on a microtask, so no Effect fiber yields a task | does splitting frames cost them |
| fix | browser-preview.ts forks the frame with PreventSchedulerYield | same, limited to the frame fiber |
| noaa, fixnoaa | antialias: false on head / on fix | size of the two together |
| frozen (2 reps) | rAF callbacks dropped after grounding | does the compositor/browser load need game frames |
| hud (2 reps) | every element except the canvas hidden | does it come from the DOM overlay |
| blank (2 reps) | 1280x720 WebGL clear on an empty page | does it come from the page at all |
| trace (2 reps) | Chrome trace of base | what those threads run |

Predictions: fix and noyield both exceed pooled base with an interval above 0; if either interval contains 0 on
Azure, splitting is not shown to matter there. Adoption needs fix or fixnoaa above 30 frames in at least 5 of 6
Azure trials; otherwise neither is enough to make the test pass and the plan must name more work.

# Third stage (registered after run 51239135995, before its own run)

Stage two hit its time budget after two repetitions because each trace took four minutes, so its fix/noaa arms are
exploratory only. Its frozen arm (no game frames at all) still spent one core each on the renderer compositor thread
and the browser main thread, and both Azure traces show the browser process posting PostSynthesizeMouseMove 20,000 to
28,000 times a second, starting when the canvas click acquires the pointer lock.

| arm | change | question |
|---|---|---|
| base, base2 | none (chrome-headless-shell) | noise |
| deny | requestPointerLock is refused | is the held lock what costs the frames |
| chan | channel: 'chromium' (full Chromium, the chromium-real-input browser) | does the full browser avoid the loop |
| channoaa, chanfix | chan plus antialias: false / plus PreventSchedulerYield | is anything else still needed |

The e2e job runs the unmodified smoke #12 and performance-budget specs with retries 0, in the order
shell, full, full, shell, three repeats each; the only difference is the project's channel.

Predictions: deny and chan both exceed pooled base with an interval above 0, and their compositor thread uses less
than 0.3 core. If deny does not, the lock is not the cause. If deny does and chan does not, the full browser loops too
and changing the channel is refuted. The channel change is sufficient for #12 only if every full-browser #12 run on
Azure passes (6 of 6 per machine) and the shell runs on the same machine do not.

# Fourth stage (registered after run 51253958799, before its own run)

Stage three confirmed the lock as the source of the compositor and browser load (deny: both below 50 ms per trial) and
refuted the channel change as sufficient (EPYC 7763: the real #12 failed 6 of 6 on the full browser). With the lock
refused the main thread runs 0.84 core there and #12 still gains 24 to 38 frames.

Every arm refuses the lock. deny2 is the A/A pair; denynoaa, denyfix, denyfixnoaa and denynosave (the 5 s autosave
timer is dropped) size one remaining cost each; denybefore150 repeats the #150 comparison without the loop's noise;
denyprof (2 reps) records a CPU profile and is excluded from comparisons.

The e2e job runs the unmodified #12 with retries 0, three repeats per step, in the order O A B B A O:
O nothing changed; A e2e/helpers/session.ts refuses the lock; B is A plus antialias: false plus PreventSchedulerYield.

Predictions: an arm matters when its interval against pooled deny+deny2 excludes 0. A candidate is sufficient when its
real #12 passes 6 of 6 on every machine; one failure refutes it. If B fails, the plan must name main-thread work from
the denyprof profile and the denynosave/denybefore150 sizes.

# Fifth stage (registered after run 51256567171, before its own run)

Candidate C is the plan's proposal: session.ts refuses the lock and browser-preview.ts forks the frame with
PreventSchedulerYield; antialiasing is untouched. Order O C C O, three repeats, retries 0, on three runners, with the
performance-budget specs included. C is refuted for #12 by a single #12 failure on any runner. performance-budget never
clicks the canvas, so only the frame change can move it; its pass counts are reported without a sufficiency claim.

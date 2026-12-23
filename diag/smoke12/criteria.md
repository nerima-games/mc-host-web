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

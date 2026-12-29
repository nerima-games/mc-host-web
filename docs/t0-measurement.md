# T0 measurement

Run these measurements on the operator's Mac after the coordinator announces the start. Use the same commit and a fresh output directory for every run. Keep the machine on AC power and leave other heavy work stopped. Begin only between 01:00 and 07:00 JST with the one-minute load at most 30 and the five-minute load below 32. The stricter one-minute limit is required by the performance contract.

Use a dedicated jj workspace with the target commit as its parent. Prepare dependencies before the measurement. Build and serve the measured commit:

```sh
PAGES_BASE_PATH=/mc-host-web/ lockf -k /tmp/minecraft-longrun-local.lock cpuslot -- pnpm exec vite build --mode perf-debug
COMMIT_SHA="$commit" pnpm exec tsx scripts/write-version-json.ts dist/web
pnpm exec vite preview --host 127.0.0.1 --port 4173 --strictPort
```

Run the preview separately and record its PID. Check its `version.json` against the target commit. Before each measurement, record the time, `uptime`, and `pmset -g batt`; check that no other heavy work is running. Each command below retains the shared lock for the whole measurement. The coordinator has authorized keeping it for the two-hour soak.

```sh
lockf -k /tmp/minecraft-longrun-local.lock cpuslot -- pnpm exec tsx scripts/perf/measure.ts --url "$url" --out "$frames"
lockf -k /tmp/minecraft-longrun-local.lock cpuslot -- pnpm exec tsx scripts/perf/measure.ts --scenario soak --url "$url" --out "$soak"
lockf -k /tmp/minecraft-longrun-local.lock cpuslot -- pnpm exec tsx scripts/perf/measure-save-quit.ts --url "$url" --out "$save"
```

The first command runs five frame and movement samples at each distance. The second runs one shared R5/R6 soak. Run it five times using five different directories. A soak takes at least two hours; spread the five runs over multiple nights and retain each result before starting the next. If sleep, load, or missing evidence invalidates a run, retain the reason and collect a replacement in another window. Do not select the best five from valid runs. The third command records five normal save-and-quit runs in `save-quit.json`.

For the first save after an update, run the save command with `--case first-save-after-update --world-from <older-checkout>`. For the full-save case, use `--case full-save`. Give each its own output directory. Record these separately from the normal case and check the unresolved scope decision before applying the three-second criterion.

After each command, record its exit code and `uptime`. Inspect the run's load evidence and `pmset -g log` evidence, including missing or incomplete coverage. Keep invalid runs and their reasons in the raw archive, and exclude them from a verdict. Do not publish a passing result from incomplete evidence. Save the five valid soak directories, then merge them with the frame directory:

```sh
pnpm exec tsx scripts/perf/merge.ts --frames "$frames" --soak "$soak1" --soak "$soak2" --soak "$soak3" --soak "$soak4" --soak "$soak5" --out "$merged"
pnpm exec tsx scripts/status/catalog-to-status.ts --t0 "$save/save-quit.json" --commit "$commit" "$catalog_report"
```

The merge writes R1 through R6 and `checks.json`; its 48-hour and commit rules still apply. The catalog command prints the save verdict alongside the supplied catalog report; it does not create a status asset. The status registry accepts `catalog/*` only from the host nightly workflow, so attaching the raw save record to `status-t0` does not by itself publish that catalog verdict. Preserve the five save durations, dirty and unsaved chunk counts, individual R1–R6 values, median and worst values, invalid runs, and their reasons. Follow the T0 publication procedure to attach the merged status and raw archive to `status-t0`, including `save-quit.json`. Obtain approval before creating or updating a release. Stop only the preview process started for this measurement.

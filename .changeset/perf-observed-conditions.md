---
'@nerima-games/mc-host-web': patch
---

Derive the four performance measurement conditions from observations of the running build, add the read-only `perf.columns` QA operation, wait for the render ring before the measured window, and launch the measurement browser muted. The `--adapter` option of `scripts/perf/measure.ts` is gone, and the measured build must be `vite build --mode perf-debug`.

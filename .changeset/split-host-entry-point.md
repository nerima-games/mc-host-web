---
'@nerima-games/mc-host-web': patch
---

Move the host entry point's music, rendering, settings, workstation screen, redstone state and portal travel wiring into their own modules so `main.ts` only assembles and calls them. Game behavior is unchanged.

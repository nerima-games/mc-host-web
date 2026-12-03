---
'@nerima-games/mc-host-web': patch
---

Wait for furnace cook progress and the smelted output in the e2e progression test instead of a fuel label the simulation clears in the same frame, and bound those waits by the remaining test budget so they report their own timeout diagnostics.

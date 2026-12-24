---
'@nerima-games/mc-host-web': patch
---

Decide whether a lost pointer lock may pause from the already-loaded vitals, so losing the lock while a frame holds the world commit no longer throws `AsyncFiberError`.

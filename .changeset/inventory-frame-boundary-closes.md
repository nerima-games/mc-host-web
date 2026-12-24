---
'@nerima-games/mc-host-web': patch
---

Evaluate the pause permission at the frame boundary when the browser drops pointer lock, so losing the lock while a frame holds the world commit no longer throws `AsyncFiberError`.

---
'@nerima-games/mc-host-web': patch
---

Generate the world from the multiplayer server's seed. When it differs from the saved world's seed, the saved chunks are not read and saving is suspended, so the saved world is not overwritten.

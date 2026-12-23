---
'@nerima-games/mc-host-web': patch
---

Generate the Nether with its own terrain generator. A saved session is migrated once, to format 20: Nether and End chunks that were never edited and hold no saved state are rebuilt, a player standing in one is moved to safe ground, and mobs in them are removed. The previous revision is kept as the session's checkpoint, which lasts until the next save. A session opened in multiplayer keeps its saved Nether chunks, because the server still generates the Nether with the overworld generator; its End chunks are rebuilt as in single-player.

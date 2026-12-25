---
'@nerima-games/mc-host-web': patch
---

Update to mc-server 0.3.2, mx-gameplay 0.24.0 and mc-physics 0.6.1.

- Walking in multiplayer no longer pulls the player back when the server answers late.
- Multiplayer commands are no longer refused as stale while a brewing stand, a furnace or a status effect runs.
- A dead multiplayer player stays dead until they respawn, and a player who left in the Nether or the End rejoins there with their items.
- The multiplayer server now lets players walk through plants, torches and ladders and stand on slabs, as the game screen already showed.
- Mending repairs the held tool in any hotbar slot, so the anvil now puts a mending book on tools.
- A player pressed against a wall no longer stops at the seam between two blocks while climbing a ladder or coming down from a jump.
- A placed furnace, chest or ender chest faces the player.

---
'@nerima-games/mc-host-web': patch
---

Redstone parts, doors and stairs can be placed again in single player, facing the way the player aims. The circuit reads each part's facing, repeater delay and comparator mode from its block state, so what is drawn matches what it does, also after a reload. Parts in existing saves keep behaving as before. Clicking a repeater no longer places the held block.

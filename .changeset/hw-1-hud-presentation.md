---
'@nerima-games/mc-host-web': patch
---

Pass the HUD presentation (time of day, coordinates, status effect categories, death cause) and the item display language to mx-ui, pulse the crosshair when a melee hit lands, and send a refused canvas pointer-lock click into the Esc cooldown. The flush stop hook is built only in the screens-debug build.

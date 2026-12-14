---
'@nerima-games/mc-host-web': patch
---

Bundle DotGothic16, Noto Sans JP (400 and 700) and JetBrains Mono (400 and 600) as subsetted WOFF2 files served from the site, so screens no longer depend on fonts installed on the player's machine. Noto Sans JP is split into four unicode-range parts and loads only the parts a screen uses.

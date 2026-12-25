---
'@nerima-games/mc-host-web': patch
---

Fix five defects found before the release.

- A regeneration pulse now heals once in single player. The host healed again for every pulse the gameplay stage had already applied.
- The enchanting table offers what the held item can take in single player, up to several enchantments in one offer. Items mc-sim gives no enchantability, and multiplayer, keep the former offers.
- The world list shows how full the site's storage is, how much of it the worlds take, and a warning when the browser may delete saves.
- Creating a world asks the browser to keep the saves. The world is created whatever the answer is.
- The world creation screen fits a phone held sideways, bottom border included.

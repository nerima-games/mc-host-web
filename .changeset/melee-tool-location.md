---
'@nerima-games/mc-host-web': patch
---

Name the selected hotbar slot as the `toolLocation` of every melee attack request, so mx-gameplay applies the held weapon's damage and enchantments and wears it in the hit's commit instead of the host. Each singleplayer tick now drops the enchantment and custom-name records of inventory slots that gameplay emptied, such as a broken weapon's slot.

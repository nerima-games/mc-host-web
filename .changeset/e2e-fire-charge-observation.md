---
'@nerima-games/mc-host-web': patch
---

Add `itemUse.ignitedBlock` to the QA gameplay snapshot: when a fire charge or flint and steel starts a fire, the block ID in that cell as the result arrives, or `null` if the cell cannot be read. Other item uses omit the field. Natural fire burns out within 8 ticks, so a later world read can miss it.

Add the QA operations `gameplay.enterCraftingRefuge`, which moves the player to a platform out of ground-mob reach, and `gameplay.leaveCraftingRefuge`, which returns them and removes nearby natural hostiles.

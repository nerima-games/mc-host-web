---
'@nerima-games/mc-host-web': patch
---

Preserve container contents when blocks are broken or destroyed by explosions.

Pistons do not move chests, shulker boxes, dispensers, droppers, or hoppers. Java Edition breaks a pushed shulker box into an item; this host leaves it in place. Furnaces are outside this change and remain movable by pistons.

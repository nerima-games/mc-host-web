---
'@nerima-games/mc-host-web': patch
---

Redstone circuits carry on where they were when a world is reopened: a door held open through a locked repeater, a comparator or a pair of torches no longer closes on loading. The save now records the output of every repeater, comparator and torch, which raises the session format to version 23. Worlds saved by earlier versions still open; their circuits restart once, as before.

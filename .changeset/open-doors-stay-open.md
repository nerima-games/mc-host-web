---
'@nerima-games/mc-host-web': patch
---

An open door no longer closes by itself when its chunk loads without a redstone signal. A door closes on its own only when a signal that reached it goes off while the door is loaded; if the signal went off while the door was not loaded, the door stays open.

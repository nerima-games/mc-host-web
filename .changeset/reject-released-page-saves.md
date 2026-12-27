---
'@nerima-games/mc-host-web': patch
---

Prevent a page that has given up a world from overwriting a newer save or restoring a deleted world. Keep synchronous save snapshots and hidden network updates from delaying the unload journal across pagehide.

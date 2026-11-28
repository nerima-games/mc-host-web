---
'@nerima-games/mc-host-web': patch
---

Yield to the event loop before encoding each chunk of a session save, so a save no longer holds the main thread for the whole encode and rendered frames keep arriving.

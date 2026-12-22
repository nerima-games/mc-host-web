---
'@nerima-games/mc-host-web': patch
---

The session persistence status reads `saved` only when the saved generation has caught up with the session, not when a flush that started before the latest change finishes.

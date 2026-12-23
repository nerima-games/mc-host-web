---
'@nerima-games/mc-host-web': patch
---

The session persistence status reads `saved` only when the saved generation covers every change made to the session, not when a flush that started before the latest change finishes. Movement and view changes are still autosaved but do not hold the status at `dirty`.

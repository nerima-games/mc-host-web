---
'@nerima-games/mc-host-web': patch
---

The session persistence status reads `saved` only when the saved generation covers every change made to the session, not when a flush that started before the latest change finishes. Changes that happen on every frame (movement, view, hunger exhaustion, furnace and brewing progress) are still autosaved but do not hold the status at `dirty`.

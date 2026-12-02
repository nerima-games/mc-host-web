---
'@nerima-games/mc-host-web': patch
---

Pause synchronously when Escape opens the pause menu so the overlay is never visible before the session is paused. A Save and Quit click immediately after Escape is now handled instead of dropped, and Options opens the settings dialog without waiting for a frame.

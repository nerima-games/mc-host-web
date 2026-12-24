---
"@nerima-games/mc-host-web": patch
---

A world played without saving is never reported as saved: before a reload and after a crash the page offers the export instead. Storage that works again is used on the next load. A crashed session leaves for the title, a failed frame shows the crash screen, and the game pauses under an error screen and while the graphics context is lost.

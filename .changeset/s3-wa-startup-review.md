---
"@nerima-games/mc-host-web": patch
---

A failed save before a reload keeps the page open, a boot failure keeps its own message, and a crash during loading stops the session once it exists. When that save fails, the player can export the world as a zip before reloading. After a crash, a failed save offers retry and export, and going to the title waits for the save.

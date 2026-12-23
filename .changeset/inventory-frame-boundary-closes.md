---
'@nerima-games/mc-host-web': patch
---

Apply inventory and pause closes from network and pause-menu callers at the frame boundary, so a close no longer fails while a frame holds the world commit.

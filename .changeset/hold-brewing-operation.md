---
'@nerima-games/mc-host-web': patch
---

In multiplayer, inserting, collecting or drinking right after opening a brewing stand is no longer ignored. An operation asked for before the server answers the open command now waits for that answer and is sent once. Closing the stand or opening another one cancels it.

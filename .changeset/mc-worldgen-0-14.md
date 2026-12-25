---
'@nerima-games/mc-host-web': patch
---

Update the world generator (mc-worldgen) to 0.14.0. Newly saved chunks (sections of the world) use a new format, v4, that takes less storage. Worlds saved by earlier builds still open, and each chunk is rewritten in the new format the next time it is saved.

---
'@nerima-games/mc-host-web': patch
---

Move the cursor to the canvas before faking pointer lock in the e2e suite, so the next click's cursor jump is not read as camera movement.

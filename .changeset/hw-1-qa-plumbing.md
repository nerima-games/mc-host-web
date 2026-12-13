---
'@nerima-games/mc-host-web': patch
---

Carry the state-changing QA command count into the transport that replaces the boot-time one, and drop pointer movement, native clicks, and touch look deltas that piled up while a capture freeze held the frame loop.

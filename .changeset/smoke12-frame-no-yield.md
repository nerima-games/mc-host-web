---
'@nerima-games/mc-host-web': patch
---

Keep each browser preview frame on one animation callback so the frame loop is not split across timer yields.

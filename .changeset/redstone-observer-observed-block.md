---
'@nerima-games/mc-host-web': patch
---

Observers pulse when the block they watch changes. The host reports each observer's watched block to the redstone runtime, which samples that block itself instead of relying on the host-supplied active state.

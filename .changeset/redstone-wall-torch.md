---
'@nerima-games/mc-host-web': patch
---

Redstone wall torches (`redstone_wall_torch`), which the host used to ignore, now work in circuits. A torch powers the parts next to it, never the block it is attached to. It stops while it is attached to a powered redstone lamp; power passing through a plain block such as stone does not stop it yet. A stopped torch still looks lit.

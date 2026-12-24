---
'@nerima-games/mc-host-web': patch
---

Powered plain blocks such as stone now pass the signal on: a redstone torch on or beside one goes out, and lamps, doors, pistons and other parts next to one react. Existing circuits can behave differently. Redstone wall torches (`redstone_wall_torch`), which the host used to ignore, now work too. A torch that has gone out still looks lit.

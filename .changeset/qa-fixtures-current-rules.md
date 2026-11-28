---
"@nerima-games/mc-host-web": patch
---

Align the QA fixtures with the current mx-gameplay and mc-worldgen rules. `gameplay.seedZombiePursuitEncounter` and `gameplay.seedLethalZombieEncounter` report the nearest spawn distance the hostile spawn rule accepts, `gameplay.spawnFullHealthEnderman` and `gameplay.spawnFullHealthBlaze` replace both fixture hostile kinds, and `gameplay.seedVillageTradingEncounter` finds the village by siting region instead of probing every chunk.

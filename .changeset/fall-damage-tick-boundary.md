---
"@nerima-games/mc-host-web": patch
---

Make the fall-damage landing clock checks tick-based and tolerant of multi-frame polls, so a legitimate catch-up no longer fails on floating-point rounding or the regeneration timer wrapping.

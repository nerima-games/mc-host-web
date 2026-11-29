---
'@nerima-games/mc-host-web': patch
---

Update mc-kernel, mc-render, mc-sim, mx-gameplay, and mx-ui, and use block blast resistance for world explosions. Override mc-kernel, mc-render, and mx-gameplay to resolve one version across the integration branch; remove those overrides once downstream packages use the updated versions. Override mc-meshing and mx-ui with versions whose exhaustive block and item tables cover the additions in mc-kernel; remove these overrides when mc-render and mc-compose respectively depend on the updated versions.

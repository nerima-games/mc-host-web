---
'@nerima-games/mc-host-web': patch
---

Render other players with mc-render's `player` model and primed TNT with its `tnt` model. The previous `remote_player` and `primed_tnt` kinds are absent from the entity model catalog of mc-render 0.15, so mc-render discarded both as unsupported entity models. The survival authority e2e fixture also uses a catalog kind now.

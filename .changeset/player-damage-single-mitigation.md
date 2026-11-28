---
"@nerima-games/mc-host-web": patch
---

Enable the HUD Respawn button by passing `onRespawn` to the mx-ui HUD view, and stop applying armour twice to damage the gameplay stages already handled. Hostile contact and explosion damage is subtracted from the vitals by the entities stage, so the host now only plays the hurt cue for it. Fire contact damage arrives armour-reduced and armour-worn but not subtracted, so the host subtracts it without reducing or wearing it again. Damage the host raises itself is still reduced and worn once.

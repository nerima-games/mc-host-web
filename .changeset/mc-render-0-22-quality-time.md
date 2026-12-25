---
"@nerima-games/mc-host-web": minor
---

A machine that draws only a few frames per second now lowers its graphics quality after two seconds of slow frames. It used to wait for about 30 frames, which took 20 seconds at 1.5 FPS. The time of each frame is measured before the simulation limits it to 0.05 seconds.

mc-render 0.22.0 draws pistons, furnaces and similar blocks with the face that matches their direction. mc-kernel 0.22.0 adds the milk bucket item, which has no source in the game yet.

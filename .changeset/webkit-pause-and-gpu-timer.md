---
---

In WebKit, `ux-04` supplies the mouse movement that Playwright reports as 0. The GPU time check is left out of a browser other than Chromium that has no GPU timer. These runs do not check the movement of a real Safari or the GPU time in Firefox and WebKit. Tests only.

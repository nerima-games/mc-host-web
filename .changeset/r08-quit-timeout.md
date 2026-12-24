---
'@nerima-games/mc-host-web': patch
---

Show the quit screen's failure choices when "Save and Quit to Title" fails or takes more than 10 seconds, and when the save after a crash takes that long. The save keeps running, and the page still leaves when it succeeds. Export, retry, and quitting without saving now work from that screen. Closing or reloading the page while the quit screen is up, or while a save after a crash or before an update reload has not succeeded, asks for confirmation.

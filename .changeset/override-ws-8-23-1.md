---
'@nerima-games/mc-host-web': patch
---

Override ws to 8.23.1 because @nerima-games/mc-server pins it to 8.22.0, which GHSA-37g9-w4hg-h9qr affects. Remove the override once the upstream package declares ws 8.23.0 or later.

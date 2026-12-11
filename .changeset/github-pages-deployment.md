---
'@nerima-games/mc-host-web': patch
---

Prepare the web build for GitHub Pages: persist under the `tsumiki-lands` storage namespace (IndexedDB database and localStorage keys, so saves from earlier development builds are no longer read), navigate with relative URLs, serve under a configurable base path, ship a Content-Security-Policy meta, `404.html` and `.nojekyll`, and add a `v*` tag deploy workflow that keeps the previous two versions' assets and checks size limits.

#!/usr/bin/env bash
exec bash e2e/break/prove.sh 'touching the portal moves the player to the End=no-travel' 'touching the portal moves the player to the End=position-only' \
  -- --config playwright.catalog.config.ts --grep 't3/X-12 standing on: end_portal' e2e/catalog/exec/s02c.catalog.ts

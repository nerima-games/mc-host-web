#!/usr/bin/env bash
exec bash e2e/break/prove.sh 'arrivals announced for c1=arrival-none' 'arrivals announced for c1=arrival-twice' 'arrivals announced for c1=arrival-elsewhere' \
  'one result, accepted=answer-none' 'one result, accepted=answer-twice' 'SomethingNew without a reason=unknown-message' \
  -- --config e2e/break/playwright.x10.config.ts --grep 'X-10 (EndPortalUse|NetherPortalUse)' s12-x10-protocol

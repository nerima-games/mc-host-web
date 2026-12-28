# Stale save model

`StaleSave.tla` models one old page, its unload journal, and a new page.
`Close` writes the journal before releasing the lock. A save transaction issued
before release finishes before adoption or deletion; a failed comparison may
retry. The model abstracts a whole atomic storage transaction into one step.
It assumes the journal was written successfully and does not model its format.
The model does not cover the order within `pagehide`: the journal, the released
marker, and the lock release. Unit tests check that order.

From the repository root, run
`java -cp /path/to/tla2tools.jar tlc2.TLC -config formal/StaleSave.cfg formal/StaleSave.tla`
with the TLA+ tools JAR to check the fenced model. `StaleSaveBroken.cfg` and
`StaleSaveBrokenResurrection.cfg` set `Fence` to false and check rollback and
resurrection separately.

## Journal adoption model

`formal/JournalAdoption.tla` models a single journal and live head. It checks
whether `follows` permits adoption for an existing or new world, including a
save issued before the journal was written. It also models damaged and future
journals, an already adopted revision, and keeping the journal without a lock.
Deletion is the completed, lock-protected operation: it removes the journal
before removing the live and checkpoint heads. Lock ownership remains fixed.
Storage errors, partial deletion, record contents, and transactions competing
during adoption are not modeled.
The finite revision labels distinguish a save covered by `follows` from a
newer unrelated save. The invariants check rollback, resurrection, retention
after adoption, removal without a lock, and the adoption preconditions.

From the repository root, use the same TLA+ tools JAR:

```sh
java -cp /path/to/tla2tools.jar tlc2.TLC -config formal/JournalAdoption.cfg formal/JournalAdoption.tla
```

The `formal/JournalAdoptionBrokenFollows.cfg`,
`formal/JournalAdoptionBrokenDelete.cfg`, and
`formal/JournalAdoptionBrokenLock.cfg` configurations disable one guard each.
Each must produce the named invariant violation.

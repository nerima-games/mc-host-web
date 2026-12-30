# Stale save model

`StaleSave.tla` models one old page, its unload journal, and a new page.
`Close` attempts to write the journal before releasing the lock, including the
case where that write fails. A save transaction issued
before release finishes before adoption or deletion; a failed comparison may
retry. The model abstracts a whole atomic storage transaction into one step.
It does not model the journal format. `FailedReleaseNoIssue` checks that a failed
journal write does not let the old page issue a new save after release. It does
not guarantee that unsaved changes survive a failed journal write.
The model does not cover the order within `pagehide`: the journal, the released
marker, and the lock release. Unit tests check that order.

From the repository root, run
`java -cp /path/to/tla2tools.jar tlc2.TLC -config formal/StaleSave.cfg formal/StaleSave.tla`
with the TLA+ tools JAR to check the fenced model. `StaleSaveBroken.cfg` and
`StaleSaveBrokenResurrection.cfg` set `Fence` to false and check rollback and
resurrection separately.
`StaleSaveBrokenAdoption.cfg` leaves the live head unchanged on adoption and
must violate `NoLoss`. `StaleSaveBrokenOldLoss.cfg` is a passing control: it
assumes a successful journal write and checks only `JournalOnRelease`, the former
`NoLoss`, even though adoption is broken. `StaleSaveBrokenRelease.cfg` disables
the fence and must violate `FailedReleaseNoIssue` after a failed write.

## Journal adoption model

`formal/JournalAdoption.tla` models a single journal and live head. It checks
whether `follows` permits adoption for an existing or new world, including a
save issued before the journal was written. It also models damaged and future
journals, an already adopted revision, and keeping the journal without a lock.
For a new world, `follows` can contain both the absent head and the revision
of its first in-flight save.
Deletion is the completed, lock-protected operation: it removes the journal
before removing the live and checkpoint heads. Lock ownership remains fixed.
Storage errors, partial deletion, record contents, and transactions competing
during adoption are not modeled.
The finite revision labels distinguish a save covered by `follows` from a
newer unrelated save. The invariants check rollback, resurrection, retention
after adoption, removal without a lock, and the adoption preconditions. The
input recorded at adoption determines whether the valid journal must reach the
live head and whether a future journal must remain. A consumed journal must
be removed while the lock is held. These are safety checks after an adoption
attempt; they do not require an attempt eventually to occur.

From the repository root, use the same TLA+ tools JAR:

```sh
java -cp /path/to/tla2tools.jar tlc2.TLC -config formal/JournalAdoption.cfg formal/JournalAdoption.tla
```

The `formal/JournalAdoptionBrokenFollows.cfg`,
`formal/JournalAdoptionBrokenDelete.cfg`, and
`formal/JournalAdoptionBrokenLock.cfg` configurations disable one guard each.
Each must produce the named invariant violation.
`JournalAdoptionBrokenDiscard.cfg` and `JournalAdoptionBrokenInflight.cfg`
discard journals that should be applied. `JournalAdoptionBrokenFuture.cfg`
removes a future journal, and `JournalAdoptionBrokenRetain.cfg` keeps a
consumed journal. Each must violate its configured invariant.
`JournalAdoptionBrokenMatchFollows.cfg` and
`JournalAdoptionBrokenMatchCheckpoint.cfg` independently remove the two
adoption guards and must each violate `AdoptionMatches`.

The separate `LifecycleSpec` in `JournalAdoption.tla` models one old-page
write, pagehide, lock handoff, and a successor's adoption and deletion. A pending write can
settle successfully or fail; release waits for it, and a superseded page cannot
start a write. The successor's adoption is one atomic step. The model does not
cover journal replacement, page destruction, or IndexedDB transaction ordering.
Run the lifecycle checks with the same JAR:

```sh
java -cp /path/to/tla2tools.jar tlc2.TLC -config formal/lifecycle/JournalAdoptionLifecycle.cfg formal/JournalAdoption.tla
java -cp /path/to/tla2tools.jar tlc2.TLC -config formal/lifecycle/JournalAdoptionEarlyRelease.cfg formal/JournalAdoption.tla
java -cp /path/to/tla2tools.jar tlc2.TLC -config formal/lifecycle/JournalAdoptionLateWrite.cfg formal/JournalAdoption.tla
```

The first must pass `NoResurrection`; the other two must violate it. These
configurations are run separately from the existing formal check script.

Run `nix develop .#formal --command node scripts/formal/check.mjs` to check all
configurations and the expected state counts of the passing configurations.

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

The separate `LifecycleSpec` in `formal/JournalAdoption.tla` starts with a
valid journal for a new world, with `follows = [null]`, and an old-page head
read already in progress. It models separate head and world-index reads and
batches. A pending batch can succeed or fail; after
pagehide, the old page cannot start a batch and releases its lock only when the
pending batch settles. After a pending head batch succeeds, its index read can
start after pagehide because that read uses `readBatch`. The model checks that
deletion leaves neither head nor index. It serializes an issued batch before a successor's adoption or deletion,
as required by the shared IndexedDB transaction scope.

The successor's adoption and deletion acquire the world lock separately.
Between them another page can acquire the lock; a deletion attempt while it
is held fails without deleting. The successor's adoption is one atomic step.
The successor can also skip adoption when the old page still holds the lock,
or when the old page has already removed the journal. It can delete the listed
world after the old page releases the lock.
The model does not cover journal replacement or page destruction.

The `JournalAdoptionLateWrite.cfg` counterexample holds the old page's head read
until after pagehide, successor adoption, and deletion. If the old page's
superseded storage guards are removed, the read sees no head and
`adoptSessionChanges` accepts `[null]`; the resulting head batch uses the
observed absent value as its expected value. This is the sequence in
`test/hd-m1-platform-adoption.test.ts`.

The `JournalAdoptionLateIndex.cfg` counterexample saves the old head and reads
an absent index as `createWorldRecord`'s expected value. The title skips adoption
because the old page holds the lock. After pagehide and lock release, the title
deletes the world. Without the write guard, the old page starts its index batch
after deletion; the index is still absent, so the expected value matches and
the index alone returns. In both cases the expected-value comparison applies.
The first fault configuration restricts exploration to the delayed-head-read
scenario; the normal configuration has no such restriction.

Run the lifecycle checks with the same JAR:

```sh
java -cp /path/to/tla2tools.jar tlc2.TLC -config formal/JournalAdoptionLifecycle.cfg formal/JournalAdoption.tla
java -cp /path/to/tla2tools.jar tlc2.TLC -config formal/JournalAdoptionLateWrite.cfg formal/JournalAdoption.tla
java -cp /path/to/tla2tools.jar tlc2.TLC -config formal/JournalAdoptionLateIndex.cfg formal/JournalAdoption.tla
```

The first must pass `NoResurrection`; the other two must violate it.

Run `nix develop .#formal --command node scripts/formal/check.mjs` to check all
configurations and the expected state counts of the passing configurations.
The command also runs the graph conversion tests and regenerates the labeled
`JournalAdoptionLifecycle` graph in a temporary directory. It compares the
result with `formal/journal-adoption-lifecycle.graph.json` and fails if they
differ. The graph retains initial states and explicitly emitted labeled edges;
implicit stuttering steps are not added.

## Brewing pending operation model

`formal/BrewingPending.tla` models one open request with at most one held
operation. `FirstHeldSent` checks the identity of the operation dispatched when
that open is accepted. The model abstracts the dispatch as one step; `sent` is
not a count of network attempts or server-side applications. `Retry` models
bounded retries while the open is pending. The model does not cover a preceding
command, retries after dispatch, server deduplication, or inventory and stand
validation. Client and server behavior require separate verification.

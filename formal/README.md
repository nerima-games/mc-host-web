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

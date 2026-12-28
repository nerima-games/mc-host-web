---------------------------- MODULE StaleSave ----------------------------
EXTENDS Naturals, TLC
CONSTANT Fence
VARIABLES owner, released, journal, live, phase, expected, issued, adopted, deletedOnce
vars == <<owner, released, journal, live, phase, expected, issued, adopted, deletedOnce>>

Init == /\ owner = "old" /\ released = FALSE /\ journal = FALSE
        /\ live = "base" /\ phase = "idle" /\ expected = "base"
        /\ issued = FALSE /\ adopted = FALSE /\ deletedOnce = FALSE
Start == /\ phase = "idle" /\ phase' = "reading"
         /\ UNCHANGED <<owner, released, journal, live, expected, issued, adopted, deletedOnce>>
Read == /\ phase = "reading" /\ expected' = live /\ phase' = "ready"
        /\ UNCHANGED <<owner, released, journal, live, issued, adopted, deletedOnce>>
Issue == /\ phase = "ready" /\ (~Fence \/ ~released)
         /\ issued' = TRUE /\ phase' = "issued"
         /\ UNCHANGED <<owner, released, journal, live, expected, adopted, deletedOnce>>
Commit == /\ phase = "issued" /\ live = expected
          /\ live' = "old" /\ phase' = "done" /\ issued' = FALSE
          /\ UNCHANGED <<owner, released, journal, expected, adopted, deletedOnce>>
Retry == /\ phase = "issued" /\ live # expected
         /\ phase' = "reading" /\ issued' = FALSE
         /\ UNCHANGED <<owner, released, journal, live, expected, adopted, deletedOnce>>
Close == /\ owner = "old"
         /\ journal' = TRUE /\ released' = TRUE /\ owner' = "new"
         /\ UNCHANGED <<live, phase, expected, issued, adopted, deletedOnce>>
Adopt == /\ owner = "new" /\ journal /\ ~adopted /\ ~issued
         /\ live' = "journal" /\ adopted' = TRUE
         /\ UNCHANGED <<owner, released, journal, phase, expected, issued, deletedOnce>>
Play == /\ adopted /\ live = "journal" /\ ~issued /\ live' = "new"
        /\ UNCHANGED <<owner, released, journal, phase, expected, issued, adopted, deletedOnce>>
Delete == /\ adopted /\ live \in {"journal", "new"} /\ ~issued /\ live' = "deleted"
          /\ deletedOnce' = TRUE
          /\ UNCHANGED <<owner, released, journal, phase, expected, issued, adopted>>
Next == Start \/ Read \/ Issue \/ Commit \/ Retry \/ Close \/ Adopt \/ Play \/ Delete
Spec == Init /\ [][Next]_vars
NoLoss == released => journal
NoRollback == adopted => live # "old"
NoResurrection == deletedOnce => live = "deleted"
=============================================================================

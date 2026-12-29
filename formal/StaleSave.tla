---------------------------- MODULE StaleSave ----------------------------
EXTENDS Naturals, TLC
CONSTANTS Fence, WriteOnAdopt
VARIABLES owner, released, journal, live, phase, expected, issued, adopted, deletedOnce, adoptionAttempted
vars == <<owner, released, journal, live, phase, expected, issued, adopted, deletedOnce, adoptionAttempted>>

Init == /\ owner = "old" /\ released = FALSE /\ journal = FALSE
        /\ live = "base" /\ phase = "idle" /\ expected = "base"
        /\ issued = FALSE /\ adopted = FALSE /\ deletedOnce = FALSE /\ adoptionAttempted = FALSE
Start == /\ phase = "idle" /\ phase' = "reading"
         /\ UNCHANGED <<owner, released, journal, live, expected, issued, adopted, deletedOnce, adoptionAttempted>>
Read == /\ phase = "reading" /\ expected' = live /\ phase' = "ready"
        /\ UNCHANGED <<owner, released, journal, live, issued, adopted, deletedOnce, adoptionAttempted>>
Issue == /\ phase = "ready" /\ (~Fence \/ ~released)
         /\ issued' = TRUE /\ phase' = "issued"
         /\ UNCHANGED <<owner, released, journal, live, expected, adopted, deletedOnce, adoptionAttempted>>
Commit == /\ phase = "issued" /\ live = expected
          /\ live' = "old" /\ phase' = "done" /\ issued' = FALSE
          /\ UNCHANGED <<owner, released, journal, expected, adopted, deletedOnce, adoptionAttempted>>
Retry == /\ phase = "issued" /\ live # expected
         /\ phase' = "reading" /\ issued' = FALSE
         /\ UNCHANGED <<owner, released, journal, live, expected, adopted, deletedOnce, adoptionAttempted>>
Close == /\ owner = "old"
         /\ journal' = TRUE /\ released' = TRUE /\ owner' = "new"
         /\ UNCHANGED <<live, phase, expected, issued, adopted, deletedOnce, adoptionAttempted>>
Adopt == /\ owner = "new" /\ journal /\ ~adopted /\ ~issued
         /\ live' = (IF WriteOnAdopt THEN "journal" ELSE live) /\ adopted' = TRUE /\ adoptionAttempted' = TRUE
         /\ UNCHANGED <<owner, released, journal, phase, expected, issued, deletedOnce>>
Play == /\ adopted /\ live = "journal" /\ ~issued /\ live' = "new"
        /\ UNCHANGED <<owner, released, journal, phase, expected, issued, adopted, deletedOnce, adoptionAttempted>>
Delete == /\ adopted /\ live \in {"journal", "new"} /\ ~issued /\ live' = "deleted"
          /\ deletedOnce' = TRUE
          /\ UNCHANGED <<owner, released, journal, phase, expected, issued, adopted, adoptionAttempted>>
Next == Start \/ Read \/ Issue \/ Commit \/ Retry \/ Close \/ Adopt \/ Play \/ Delete
Spec == Init /\ [][Next]_vars
JournalOnRelease == released => journal
NoLoss == adoptionAttempted /\ ~deletedOnce /\ live # "new" => live = "journal"
NoRollback == adopted => live # "old"
NoResurrection == deletedOnce => live = "deleted"
=============================================================================

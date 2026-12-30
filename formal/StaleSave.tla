---------------------------- MODULE StaleSave ----------------------------
EXTENDS Naturals, TLC
CONSTANTS Fence, WriteOnAdopt, AllowWriteFailure
VARIABLES owner, released, journal, live, phase, expected, issued, adopted, deletedOnce, adoptionAttempted, postReleaseIssued
vars == <<owner, released, journal, live, phase, expected, issued, adopted, deletedOnce, adoptionAttempted, postReleaseIssued>>

Init == /\ owner = "old" /\ released = FALSE /\ journal = FALSE
        /\ live = "base" /\ phase = "idle" /\ expected = "base"
        /\ issued = FALSE /\ adopted = FALSE /\ deletedOnce = FALSE /\ adoptionAttempted = FALSE /\ postReleaseIssued = FALSE
Start == /\ phase = "idle" /\ phase' = "reading"
         /\ UNCHANGED <<owner, released, journal, live, expected, issued, adopted, deletedOnce, adoptionAttempted, postReleaseIssued>>
Read == /\ phase = "reading" /\ expected' = live /\ phase' = "ready"
        /\ UNCHANGED <<owner, released, journal, live, issued, adopted, deletedOnce, adoptionAttempted, postReleaseIssued>>
Issue == /\ phase = "ready" /\ (~Fence \/ ~released)
         /\ issued' = TRUE /\ phase' = "issued" /\ postReleaseIssued' = (postReleaseIssued \/ released)
         /\ UNCHANGED <<owner, released, journal, live, expected, adopted, deletedOnce, adoptionAttempted>>
Commit == /\ phase = "issued" /\ live = expected
          /\ live' = "old" /\ phase' = "done" /\ issued' = FALSE
          /\ UNCHANGED <<owner, released, journal, expected, adopted, deletedOnce, adoptionAttempted, postReleaseIssued>>
Retry == /\ phase = "issued" /\ live # expected
         /\ phase' = "reading" /\ issued' = FALSE
         /\ UNCHANGED <<owner, released, journal, live, expected, adopted, deletedOnce, adoptionAttempted, postReleaseIssued>>
Close == /\ owner = "old"
         /\ journal' \in (IF AllowWriteFailure THEN BOOLEAN ELSE {TRUE}) /\ released' = TRUE /\ owner' = "new"
         /\ UNCHANGED <<live, phase, expected, issued, adopted, deletedOnce, adoptionAttempted, postReleaseIssued>>
Adopt == /\ owner = "new" /\ journal /\ ~adopted /\ ~issued
         /\ live' = (IF WriteOnAdopt THEN "journal" ELSE live) /\ adopted' = TRUE /\ adoptionAttempted' = TRUE
         /\ UNCHANGED <<owner, released, journal, phase, expected, issued, deletedOnce, postReleaseIssued>>
Play == /\ adopted /\ live = "journal" /\ ~issued /\ live' = "new"
        /\ UNCHANGED <<owner, released, journal, phase, expected, issued, adopted, deletedOnce, adoptionAttempted, postReleaseIssued>>
Delete == /\ adopted /\ live \in {"journal", "new"} /\ ~issued /\ live' = "deleted"
          /\ deletedOnce' = TRUE
          /\ UNCHANGED <<owner, released, journal, phase, expected, issued, adopted, adoptionAttempted, postReleaseIssued>>
Next == Start \/ Read \/ Issue \/ Commit \/ Retry \/ Close \/ Adopt \/ Play \/ Delete
Spec == Init /\ [][Next]_vars
JournalOnRelease == released => journal
FailedReleaseNoIssue == journal \/ ~postReleaseIssued
NoIssueAfterRelease == ~postReleaseIssued
NoLoss == adoptionAttempted /\ ~deletedOnce /\ live # "new" => live = "journal"
NoRollback == adopted => live # "old"
NoResurrection == deletedOnce => live = "deleted"
=============================================================================

-------------------------- MODULE CheckpointJournal --------------------------
EXTENDS Naturals
CONSTANTS Checkpoint, GuardEnabled
VARIABLES saved, follows, running, wrote
vars == <<saved, follows, running, wrote>>
Init == /\ saved = ~Checkpoint
        /\ follows = ~Checkpoint
        /\ running = FALSE
        /\ wrote = FALSE
Snapshot == /\ follows' = TRUE
            /\ UNCHANGED <<saved, running, wrote>>
Begin == /\ ~running
         /\ running' = TRUE
         /\ UNCHANGED <<saved, follows, wrote>>
Commit == /\ running
          /\ saved' = TRUE
          /\ follows' = TRUE
          /\ running' = FALSE
          /\ UNCHANGED wrote
Fail == /\ running
        /\ running' = FALSE
        /\ UNCHANGED <<saved, follows, wrote>>
Write == /\ follows
         /\ (~GuardEnabled \/ saved)
         /\ wrote' = TRUE
         /\ UNCHANGED <<saved, follows, running>>
Next == Snapshot \/ Begin \/ Commit \/ Fail \/ Write
Spec == Init /\ [][Next]_vars /\ WF_vars(Commit)
NoUnsafeWrite == wrote => saved
SaveSettles == [](running => <> ~running)
=============================================================================

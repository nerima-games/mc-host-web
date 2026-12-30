------------------------- MODULE JournalAdoption -------------------------
EXTENDS TLC
CONSTANTS CheckFollows, RemoveOnDelete, RespectLock, Defect
VARIABLES live, checkpoint, journal, follows, locked, deleted, newerWritten,
          outcome, adoptedFrom, adoptedCheckpoint, attemptJournal, attemptLive, attemptCheckpoint
vars == <<live, checkpoint, journal, follows, locked, deleted, newerWritten,
          outcome, adoptedFrom, adoptedCheckpoint, attemptJournal, attemptLive, attemptCheckpoint>>

Init == /\ live \in {"absent", "base", "inflight", "journal", "new", "damaged"}
        /\ checkpoint \in BOOLEAN
        /\ journal \in {"valid", "invalid", "future", "damaged"}
        /\ follows \in {{"absent"}, {"absent", "inflight"}, {"base", "inflight"}, {"stale"}}
        /\ locked \in BOOLEAN
        /\ deleted = FALSE /\ newerWritten = (live = "new")
        /\ outcome = "pending" /\ adoptedFrom = "none" /\ adoptedCheckpoint = FALSE
        /\ attemptJournal = "none" /\ attemptLive = "none" /\ attemptCheckpoint = FALSE

InflightCommit == /\ (live = "base" \/ (live = "absent" /\ ~checkpoint /\ "absent" \in follows))
                  /\ "inflight" \in follows /\ ~deleted
                  /\ live' = "inflight"
                  /\ UNCHANGED <<checkpoint, journal, follows, locked, deleted, newerWritten,
                                  outcome, adoptedFrom, adoptedCheckpoint, attemptJournal, attemptLive, attemptCheckpoint>>

Advance == /\ ~deleted /\ live \in {"base", "inflight", "journal"}
           /\ live' = "new" /\ newerWritten' = TRUE
           /\ UNCHANGED <<checkpoint, journal, follows, locked, deleted,
                           outcome, adoptedFrom, adoptedCheckpoint, attemptJournal, attemptLive, attemptCheckpoint>>

Delete == /\ locked /\ ~deleted
          /\ live' = "absent" /\ checkpoint' = FALSE /\ deleted' = TRUE
          /\ journal' = IF RemoveOnDelete THEN "absent" ELSE journal
          /\ UNCHANGED <<follows, locked, newerWritten, outcome, adoptedFrom, adoptedCheckpoint,
                         attemptJournal, attemptLive, attemptCheckpoint>>

Adopt == /\ outcome = "pending" /\ journal # "absent"
         /\ LET result ==
              IF journal = "future" THEN "future"
              ELSE IF journal = "invalid" THEN "invalid"
              ELSE IF journal = "damaged" \/ live = "damaged" THEN "damaged"
              ELSE IF live = "journal" THEN "already"
              ELSE IF live = "absent" /\ checkpoint /\ Defect # "checkpoint" THEN "discarded"
              ELSE IF CheckFollows /\ live \notin follows THEN "discarded"
              ELSE IF Defect = "discard" \/ (Defect = "inflight" /\ live = "inflight") THEN "discarded"
              ELSE "adopted"
            IN /\ outcome' = result
               /\ attemptJournal' = journal /\ attemptLive' = live /\ attemptCheckpoint' = checkpoint
               /\ live' = IF result = "adopted" THEN "journal" ELSE live
               /\ adoptedFrom' = IF result = "adopted" THEN live ELSE "none"
               /\ adoptedCheckpoint' = IF result = "adopted" THEN checkpoint ELSE FALSE
               /\ journal' = IF result = "future" /\ Defect # "future" THEN journal
                             ELSE IF (locked \/ ~RespectLock) /\ Defect # "retain" THEN "absent" ELSE journal
         /\ UNCHANGED <<checkpoint, follows, locked, deleted, newerWritten>>

Next == InflightCommit \/ Advance \/ Delete \/ Adopt
Spec == Init /\ [][Next]_vars
NewWorldOnly == follows = {"absent", "inflight"}
NoRollback == newerWritten /\ ~deleted => live = "new"
NoResurrection == deleted => live = "absent"
NoLoss == /\ attemptJournal = "valid" /\ ~deleted /\ ~newerWritten
          /\ (attemptLive = "journal" \/ (attemptLive \in follows /\ (attemptLive # "absent" \/ ~attemptCheckpoint)))
          => live = "journal"
FutureRetained == attemptJournal = "future" /\ ~deleted => journal = "future"
ConsumedRemoved == locked /\ attemptJournal \in {"valid", "invalid", "damaged"} => journal = "absent"
NoUnlockedRemoval == ~locked => journal # "absent"
AdoptionMatches == adoptedFrom # "none" =>
  /\ adoptedFrom \in follows
  /\ (adoptedFrom = "absent" => ~adoptedCheckpoint)

LifecycleInit == /\ live = "base" /\ checkpoint = FALSE /\ journal = "valid"
                 /\ follows = {"base"} /\ locked = TRUE /\ deleted = FALSE
                 /\ newerWritten = FALSE /\ outcome = "active" /\ adoptedFrom = "idle"
                 /\ adoptedCheckpoint = FALSE /\ attemptJournal = "none"
                 /\ attemptLive = "none" /\ attemptCheckpoint = FALSE
LifecycleStart == /\ adoptedFrom = "idle" /\ (outcome = "active" \/ Defect = "late-write")
                  /\ adoptedFrom' = "issued"
                  /\ UNCHANGED <<live, checkpoint, journal, follows, locked, deleted, newerWritten,
                                  outcome, adoptedCheckpoint, attemptJournal, attemptLive, attemptCheckpoint>>
LifecycleHide == /\ outcome = "active" /\ outcome' = "releasing"
                 /\ UNCHANGED <<live, checkpoint, journal, follows, locked, deleted, newerWritten,
                                 adoptedFrom, adoptedCheckpoint, attemptJournal, attemptLive, attemptCheckpoint>>
LifecycleRelease == /\ outcome = "releasing" /\ (adoptedFrom # "issued" \/ Defect = "early-release")
                    /\ outcome' = "released" /\ locked' = FALSE
                    /\ UNCHANGED <<live, checkpoint, journal, follows, deleted, newerWritten,
                                    adoptedFrom, adoptedCheckpoint, attemptJournal, attemptLive, attemptCheckpoint>>
LifecycleAcquire == /\ outcome = "released" /\ ~locked /\ ~newerWritten
                    /\ locked' = TRUE /\ newerWritten' = TRUE
                    /\ UNCHANGED <<live, checkpoint, journal, follows, deleted, outcome, adoptedFrom,
                                    adoptedCheckpoint, attemptJournal, attemptLive, attemptCheckpoint>>
LifecycleAdopt == /\ newerWritten /\ locked /\ ~deleted /\ journal = "valid"
                  /\ live' = "journal" /\ journal' = "absent"
                  /\ UNCHANGED <<checkpoint, follows, locked, deleted, newerWritten, outcome, adoptedFrom,
                                  adoptedCheckpoint, attemptJournal, attemptLive, attemptCheckpoint>>
LifecycleDelete == /\ newerWritten /\ locked /\ ~deleted
                   /\ deleted' = TRUE /\ live' = "absent" /\ journal' = "absent"
                   /\ UNCHANGED <<checkpoint, follows, locked, newerWritten, outcome, adoptedFrom,
                                   adoptedCheckpoint, attemptJournal, attemptLive, attemptCheckpoint>>
LifecycleFinish == /\ adoptedFrom = "issued" /\ adoptedFrom' = "done"
                   /\ live' \in {live, "journal"}
                   /\ UNCHANGED <<checkpoint, journal, follows, locked, deleted, newerWritten,
                                   outcome, adoptedCheckpoint, attemptJournal, attemptLive, attemptCheckpoint>>
LifecycleNext == LifecycleStart \/ LifecycleHide \/ LifecycleRelease \/ LifecycleAcquire \/ LifecycleAdopt \/ LifecycleDelete \/ LifecycleFinish
LifecycleSpec == LifecycleInit /\ [][LifecycleNext]_vars
=============================================================================

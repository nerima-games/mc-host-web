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
NoResurrection == deleted => /\ live = "absent" /\ ~checkpoint
NoLoss == /\ attemptJournal = "valid" /\ ~deleted /\ ~newerWritten
          /\ (attemptLive = "journal" \/ (attemptLive \in follows /\ (attemptLive # "absent" \/ ~attemptCheckpoint)))
          => live = "journal"
FutureRetained == attemptJournal = "future" /\ ~deleted => journal = "future"
ConsumedRemoved == locked /\ attemptJournal \in {"valid", "invalid", "damaged"} => journal = "absent"
NoUnlockedRemoval == ~locked => journal # "absent"
AdoptionMatches == adoptedFrom # "none" =>
  /\ adoptedFrom \in follows
  /\ (adoptedFrom = "absent" => ~adoptedCheckpoint)

LifecycleInit == /\ live = "absent" /\ checkpoint = FALSE /\ journal = "valid"
                 /\ follows = {"absent"} /\ locked = "old" /\ deleted = FALSE
                 /\ newerWritten = FALSE /\ outcome = "active" /\ adoptedFrom = "head-read"
                 /\ adoptedCheckpoint = FALSE /\ attemptJournal = "waiting"
                 /\ attemptLive = "none" /\ attemptCheckpoint = FALSE
LifecyclePending == adoptedFrom \in {"head-pending", "index-pending"}
LifecycleReadHead == /\ adoptedFrom = "head-read"
                     /\ adoptedFrom' = IF live = "absent" /\ "absent" \in follows
                                        THEN "head-ready" ELSE "failed"
                     /\ attemptLive' = live
                     /\ UNCHANGED <<live, checkpoint, journal, follows, locked, deleted, newerWritten,
                                     outcome, adoptedCheckpoint, attemptJournal, attemptCheckpoint>>
LifecycleStartHead == /\ adoptedFrom = "head-ready" /\ (outcome = "active" \/ Defect = "late-write")
                      /\ adoptedFrom' = "head-pending"
                      /\ UNCHANGED <<live, checkpoint, journal, follows, locked, deleted, newerWritten,
                                      outcome, adoptedCheckpoint, attemptJournal, attemptLive, attemptCheckpoint>>
LifecycleFinishHead == /\ adoptedFrom = "head-pending"
                       /\ IF live = attemptLive
                             THEN /\ live' = "journal" /\ adoptedFrom' = "index-start"
                             ELSE /\ UNCHANGED live /\ adoptedFrom' = "failed"
                       /\ UNCHANGED <<checkpoint, journal, follows, locked, deleted, newerWritten,
                                       outcome, adoptedCheckpoint, attemptJournal, attemptLive, attemptCheckpoint>>
LifecycleStartIndexRead == /\ adoptedFrom = "index-start"
                           /\ adoptedFrom' = "index-read"
                           /\ UNCHANGED <<live, checkpoint, journal, follows, locked, deleted, newerWritten,
                                           outcome, adoptedCheckpoint, attemptJournal, attemptLive, attemptCheckpoint>>
LifecycleReadIndex == /\ adoptedFrom = "index-read" /\ adoptedFrom' = IF checkpoint THEN "done" ELSE "index-ready"
                      /\ UNCHANGED <<live, checkpoint, journal, follows, locked, deleted, newerWritten,
                                      outcome, adoptedCheckpoint, attemptJournal, attemptLive, attemptCheckpoint>>
LifecycleReadIndexForWrite == /\ adoptedFrom = "index-ready" /\ adoptedFrom' = "index-batch-ready"
                              /\ attemptLive' = IF checkpoint THEN "index-present" ELSE "index-absent"
                              /\ UNCHANGED <<live, checkpoint, journal, follows, locked, deleted, newerWritten,
                                              outcome, adoptedCheckpoint, attemptJournal, attemptCheckpoint>>
LifecycleStartIndex == /\ adoptedFrom = "index-batch-ready" /\ (outcome = "active" \/ Defect = "late-index")
                       /\ adoptedFrom' = "index-pending"
                       /\ UNCHANGED <<live, checkpoint, journal, follows, locked, deleted, newerWritten,
                                       outcome, adoptedCheckpoint, attemptJournal, attemptLive, attemptCheckpoint>>
LifecycleFinishIndex == /\ adoptedFrom = "index-pending"
                        /\ IF checkpoint = (attemptLive = "index-present")
                              THEN /\ checkpoint' = TRUE /\ adoptedFrom' = "done"
                              ELSE /\ UNCHANGED checkpoint /\ adoptedFrom' = "failed"
                        /\ UNCHANGED <<live, journal, follows, locked, deleted, newerWritten,
                                        outcome, adoptedCheckpoint, attemptJournal, attemptLive, attemptCheckpoint>>
LifecycleWriteFails == /\ LifecyclePending /\ adoptedFrom' = "failed"
                       /\ UNCHANGED <<live, checkpoint, journal, follows, locked, deleted, newerWritten,
                                       outcome, adoptedCheckpoint, attemptJournal, attemptLive, attemptCheckpoint>>
LifecycleOldRemove == /\ adoptedFrom = "done" /\ outcome = "active" /\ locked = "old" /\ journal = "valid"
                      /\ journal' = "absent"
                      /\ UNCHANGED <<live, checkpoint, follows, locked, deleted, newerWritten, outcome,
                                      adoptedFrom, adoptedCheckpoint, attemptJournal, attemptLive, attemptCheckpoint>>
LifecycleHide == /\ outcome = "active" /\ outcome' = "releasing"
                 /\ UNCHANGED <<live, checkpoint, journal, follows, locked, deleted, newerWritten,
                                 adoptedFrom, adoptedCheckpoint, attemptJournal, attemptLive, attemptCheckpoint>>
LifecycleRelease == /\ outcome = "releasing" /\ ~LifecyclePending
                    /\ outcome' = "released" /\ locked' = "free"
                    /\ UNCHANGED <<live, checkpoint, journal, follows, deleted, newerWritten,
                                    adoptedFrom, adoptedCheckpoint, attemptJournal, attemptLive, attemptCheckpoint>>
LifecycleAcquireAdopt == /\ locked = "free" /\ attemptJournal = "waiting"
                         /\ locked' = "adopt" /\ attemptJournal' = "holding"
                         /\ UNCHANGED <<live, checkpoint, journal, follows, deleted, newerWritten, outcome,
                                         adoptedFrom, adoptedCheckpoint, attemptLive, attemptCheckpoint>>
LifecycleAdopt == /\ locked = "adopt" /\ attemptJournal = "holding" /\ journal = "valid" /\ ~LifecyclePending
                  /\ live' = "journal" /\ checkpoint' = TRUE /\ journal' = "absent"
                  /\ newerWritten' = TRUE /\ attemptJournal' = "adopted"
                  /\ UNCHANGED <<follows, locked, deleted, outcome, adoptedFrom,
                                  adoptedCheckpoint, attemptLive, attemptCheckpoint>>
LifecycleAdoptNoJournal == /\ locked = "adopt" /\ attemptJournal = "holding" /\ journal = "absent"
                           /\ attemptJournal' = "adopted"
                           /\ UNCHANGED <<live, checkpoint, journal, follows, locked, deleted, newerWritten, outcome,
                                           adoptedFrom, adoptedCheckpoint, attemptLive, attemptCheckpoint>>
LifecycleReleaseAdopt == /\ locked = "adopt" /\ attemptJournal = "adopted"
                         /\ locked' = "free" /\ attemptJournal' = "done"
                         /\ UNCHANGED <<live, checkpoint, journal, follows, deleted, newerWritten, outcome,
                                         adoptedFrom, adoptedCheckpoint, attemptLive, attemptCheckpoint>>
LifecycleOtherOpen == /\ locked = "free" /\ attemptJournal \in {"waiting", "done"} /\ ~deleted /\ ~attemptCheckpoint
                      /\ locked' = "other" /\ attemptCheckpoint' = TRUE
                      /\ UNCHANGED <<live, checkpoint, journal, follows, deleted, newerWritten, outcome,
                                      adoptedFrom, adoptedCheckpoint, attemptJournal, attemptLive>>
LifecycleOtherClose == /\ locked = "other" /\ locked' = "free"
                       /\ UNCHANGED <<live, checkpoint, journal, follows, deleted, newerWritten, outcome,
                                       adoptedFrom, adoptedCheckpoint, attemptJournal, attemptLive, attemptCheckpoint>>
LifecycleDeleteUnavailable == /\ locked = "other" /\ attemptJournal \in {"done", "skipped"}
                              /\ live = "journal" /\ ~adoptedCheckpoint
                              /\ adoptedCheckpoint' = TRUE
                              /\ UNCHANGED <<live, checkpoint, journal, follows, locked, deleted, newerWritten,
                                              outcome, adoptedFrom, attemptJournal, attemptLive, attemptCheckpoint>>
LifecycleAdoptUnavailable == /\ locked \in {"old", "other"} /\ attemptJournal = "waiting" /\ journal = "valid"
                             /\ attemptJournal' = "skipped"
                             /\ UNCHANGED <<live, checkpoint, journal, follows, locked, deleted, newerWritten,
                                             outcome, adoptedFrom, adoptedCheckpoint, attemptLive, attemptCheckpoint>>
LifecycleNoJournal == /\ attemptJournal = "waiting" /\ journal = "absent"
                      /\ attemptJournal' = "skipped"
                      /\ UNCHANGED <<live, checkpoint, journal, follows, locked, deleted, newerWritten,
                                      outcome, adoptedFrom, adoptedCheckpoint, attemptLive, attemptCheckpoint>>
LifecycleAcquireDelete == /\ locked = "free" /\ attemptJournal \in {"done", "skipped"}
                          /\ live = "journal" /\ ~deleted
                          /\ locked' = "delete"
                          /\ UNCHANGED <<live, checkpoint, journal, follows, deleted, newerWritten, outcome,
                                          adoptedFrom, adoptedCheckpoint, attemptJournal, attemptLive, attemptCheckpoint>>
LifecycleDelete == /\ locked = "delete" /\ ~deleted /\ ~LifecyclePending
                   /\ deleted' = TRUE /\ live' = "absent" /\ checkpoint' = FALSE /\ journal' = "absent"
                   /\ UNCHANGED <<follows, locked, newerWritten, outcome, adoptedFrom,
                                   adoptedCheckpoint, attemptJournal, attemptLive, attemptCheckpoint>>
LifecycleNext == IF outcome = "releasing" /\ ~LifecyclePending THEN LifecycleRelease
  ELSE LifecycleReadHead \/ LifecycleStartHead \/ LifecycleFinishHead \/ LifecycleStartIndexRead \/ LifecycleReadIndex
  \/ LifecycleReadIndexForWrite \/ LifecycleStartIndex \/ LifecycleFinishIndex \/ LifecycleWriteFails \/ LifecycleOldRemove \/ LifecycleHide
  \/ LifecycleAcquireAdopt \/ LifecycleAdopt \/ LifecycleAdoptNoJournal \/ LifecycleReleaseAdopt \/ LifecycleOtherOpen
  \/ LifecycleOtherClose \/ LifecycleDeleteUnavailable \/ LifecycleAdoptUnavailable \/ LifecycleNoJournal \/ LifecycleAcquireDelete \/ LifecycleDelete
LifecycleSpec == LifecycleInit /\ [][LifecycleNext]_vars
LateReadScenario == adoptedFrom # "head-ready" \/ deleted
=============================================================================

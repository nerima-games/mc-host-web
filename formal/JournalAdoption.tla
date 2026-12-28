------------------------- MODULE JournalAdoption -------------------------
EXTENDS TLC
CONSTANTS CheckFollows, RemoveOnDelete, RespectLock
VARIABLES live, checkpoint, journal, follows, locked, deleted, newerWritten,
          outcome, adoptedFrom, adoptedCheckpoint
vars == <<live, checkpoint, journal, follows, locked, deleted, newerWritten,
          outcome, adoptedFrom, adoptedCheckpoint>>

Init == /\ live \in {"absent", "base", "inflight", "journal", "new", "damaged"}
        /\ checkpoint \in BOOLEAN
        /\ journal \in {"valid", "invalid", "future", "damaged"}
        /\ follows \in {{"absent"}, {"base", "inflight"}, {"stale"}}
        /\ locked \in BOOLEAN
        /\ deleted = FALSE /\ newerWritten = (live = "new")
        /\ outcome = "pending" /\ adoptedFrom = "none" /\ adoptedCheckpoint = FALSE

InflightCommit == /\ live = "base" /\ "inflight" \in follows /\ ~deleted
                  /\ live' = "inflight"
                  /\ UNCHANGED <<checkpoint, journal, follows, locked, deleted, newerWritten,
                                  outcome, adoptedFrom, adoptedCheckpoint>>

Advance == /\ ~deleted /\ live \in {"base", "inflight", "journal"}
           /\ live' = "new" /\ newerWritten' = TRUE
           /\ UNCHANGED <<checkpoint, journal, follows, locked, deleted,
                           outcome, adoptedFrom, adoptedCheckpoint>>

Delete == /\ locked /\ ~deleted
          /\ live' = "absent" /\ checkpoint' = FALSE /\ deleted' = TRUE
          /\ journal' = IF RemoveOnDelete THEN "absent" ELSE journal
          /\ UNCHANGED <<follows, locked, newerWritten, outcome, adoptedFrom, adoptedCheckpoint>>

Adopt == /\ outcome = "pending" /\ journal # "absent"
         /\ LET result ==
              IF journal = "future" THEN "future"
              ELSE IF journal = "invalid" THEN "invalid"
              ELSE IF journal = "damaged" \/ live = "damaged" THEN "damaged"
              ELSE IF live = "journal" THEN "already"
              ELSE IF live = "absent" /\ checkpoint THEN "discarded"
              ELSE IF CheckFollows /\ live \notin follows THEN "discarded"
              ELSE "adopted"
            IN /\ outcome' = result
               /\ live' = IF result = "adopted" THEN "journal" ELSE live
               /\ adoptedFrom' = IF result = "adopted" THEN live ELSE "none"
               /\ adoptedCheckpoint' = IF result = "adopted" THEN checkpoint ELSE FALSE
               /\ journal' = IF result = "future" THEN journal
                             ELSE IF locked \/ ~RespectLock THEN "absent" ELSE journal
         /\ UNCHANGED <<checkpoint, follows, locked, deleted, newerWritten>>

Next == InflightCommit \/ Advance \/ Delete \/ Adopt
Spec == Init /\ [][Next]_vars
NoRollback == newerWritten /\ ~deleted => live = "new"
NoResurrection == deleted => live = "absent"
NoLoss == outcome \in {"adopted", "already"} /\ ~deleted /\ ~newerWritten => live = "journal"
NoUnlockedRemoval == ~locked => journal # "absent"
AdoptionMatches == adoptedFrom # "none" =>
  /\ adoptedFrom \in follows
  /\ (adoptedFrom = "absent" => ~adoptedCheckpoint)
=============================================================================

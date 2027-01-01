------------------------- MODULE BrewingPending -------------------------
EXTENDS Naturals, TLC

CONSTANTS Actions, MaxRetries, Defect, DropHeld
VARIABLES phase, held, sent, cancelled, retries, first, delivered
vars == <<phase, held, sent, cancelled, retries, first, delivered>>

Init == /\ phase = "opening" /\ held = "none" /\ sent = 0
        /\ cancelled = FALSE /\ retries = 0 /\ first = "none" /\ delivered = "none"

Queue(a) == /\ phase = "opening" /\ held = "none" /\ a \in Actions
            /\ held' = a
            /\ first' = a
            /\ UNCHANGED <<phase, sent, cancelled, retries, delivered>>
IgnoreLater == /\ phase = "opening" /\ held # "none"
               /\ UNCHANGED vars
Cancel == /\ phase = "opening"
          /\ phase' = (IF Defect THEN phase ELSE "closed")
          /\ held' = (IF Defect THEN held ELSE "none") /\ cancelled' = TRUE
          /\ first' = (IF Defect THEN first ELSE "none")
          /\ UNCHANGED <<sent, retries, delivered>>
Retry == /\ phase = "opening" /\ retries < MaxRetries
         /\ retries' = retries + 1
         /\ UNCHANGED <<phase, held, sent, cancelled, first, delivered>>
Reject == /\ phase = "opening"
          /\ phase' = "rejected" /\ held' = "none"
          /\ first' = "none"
          /\ UNCHANGED <<sent, cancelled, retries, delivered>>
Accept == /\ phase = "opening"
          /\ phase' = "open"
          /\ sent' = IF held = "none" \/ DropHeld THEN sent ELSE sent + 1
          /\ delivered' = IF DropHeld THEN "none" ELSE held
          /\ held' = "none"
          /\ UNCHANGED <<cancelled, retries, first>>
Next == (\E a \in Actions: Queue(a)) \/ IgnoreLater \/ Cancel \/ Retry \/ Reject \/ Accept
Spec == Init /\ [][Next]_vars /\ WF_vars(Cancel \/ Reject \/ Accept)
TypeOK == /\ phase \in {"opening", "open", "closed", "rejected"}
          /\ held \in Actions \cup {"none"} /\ sent \in 0..1
          /\ cancelled \in BOOLEAN /\ retries \in 0..MaxRetries
          /\ first \in Actions \cup {"none"} /\ delivered \in Actions \cup {"none"}
NoSendAfterCancel == cancelled => sent = 0
FirstHeldSent == phase = "open" => /\ delivered = first /\ (first = "none" \/ sent = 1)
Resolved == <>(phase # "opening")
=============================================================================

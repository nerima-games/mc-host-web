------------------------- MODULE BrewingPending -------------------------
EXTENDS Naturals, TLC

CONSTANTS Actions, MaxRetries, Defect
VARIABLES phase, held, sent, cancelled, retries
vars == <<phase, held, sent, cancelled, retries>>

Init == /\ phase = "opening" /\ held = "none" /\ sent = 0
        /\ cancelled = FALSE /\ retries = 0

Queue(a) == /\ phase = "opening" /\ held = "none" /\ a \in Actions
            /\ held' = a
            /\ UNCHANGED <<phase, sent, cancelled, retries>>
IgnoreLater == /\ phase = "opening" /\ held # "none"
               /\ UNCHANGED vars
Cancel == /\ phase = "opening"
          /\ phase' = (IF Defect THEN phase ELSE "closed")
          /\ held' = (IF Defect THEN held ELSE "none") /\ cancelled' = TRUE
          /\ UNCHANGED <<sent, retries>>
Retry == /\ phase = "opening" /\ retries < MaxRetries
         /\ retries' = retries + 1
         /\ UNCHANGED <<phase, held, sent, cancelled>>
Reject == /\ phase = "opening"
          /\ phase' = "rejected" /\ held' = "none"
          /\ UNCHANGED <<sent, cancelled, retries>>
Accept == /\ phase = "opening"
          /\ phase' = "open"
          /\ sent' = IF held = "none" THEN sent ELSE sent + 1
          /\ held' = "none"
          /\ UNCHANGED <<cancelled, retries>>
Next == (\E a \in Actions: Queue(a)) \/ IgnoreLater \/ Cancel \/ Retry \/ Reject \/ Accept
Spec == Init /\ [][Next]_vars /\ WF_vars(Cancel \/ Reject \/ Accept)
TypeOK == /\ phase \in {"opening", "open", "closed", "rejected"}
          /\ held \in Actions \cup {"none"} /\ sent \in 0..1
          /\ cancelled \in BOOLEAN /\ retries \in 0..MaxRetries
NoSendAfterCancel == cancelled => sent = 0
Resolved == <>(phase # "opening")
=============================================================================

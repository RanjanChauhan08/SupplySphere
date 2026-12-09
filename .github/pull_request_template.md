## What and why

## Does this change stock posting, reservations, approval limits or batch/quality states?  (yes / no)
If yes: which test covers it, does it keep the lock order (items by id) and the rule that stock changes only through `postStock`?

## Does it change an integration (supplier notification, carrier, CSV, scan)?  (yes / no)
If yes: is it still idempotent and does a provider outage leave the document recoverable?

## Does it add or change a migration?  (yes / no)
If yes: it is a NEW numbered file, safe on a populated database, rollback plan written below.

## Checklist
- [ ] Tests added or updated (success, invalid input, authorization, one failure path)
- [ ] `docs/tools/gen_api_docs.py` re-run if an endpoint changed
- [ ] No secrets, no real personal data

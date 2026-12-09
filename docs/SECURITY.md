# Security and industrial authorization (A04)

- **Authentication:** bcrypt passwords, short-lived access JWT plus rotating refresh token in httpOnly cookies (the browser never sees tokens), lockout after repeated failures. Finance officers must use MFA (database CHECK `privileged_mfa_required`); `MFA_DEV_ECHO` shows the code locally only.
- **Roles** (`lib/permissions.ts`): procurement officer, supplier, warehouse operator, production planner, quality inspector, finance officer. The role is read from the database on every request, so a demotion takes effect immediately.
- **Object-level rules:** foreign records return 404, never 403. A supplier user is linked through `suppliers.user_id` and sees only its own POs. Warehouse operators are limited to their assigned warehouses (`user_warehouses`).
- **Segregation of duties:** only finance approves POs above `PO_APPROVAL_LIMIT` (100000) and adjustments above `ADJUSTMENT_AUTO_LIMIT` (5000); nobody approves their own adjustment; only quality inspectors hold, release or reject batches.
- **Integrity:** append-only ledger (triggers block UPDATE/DELETE), CHECK constraints on quantities, idempotency keys on creates, duplicate delivery notes refused, every state change audited with actor, role and request id.
- **Input and output:** Zod validation on every route with unknown fields rejected; parameterised SQL only; CSV export neutralises `= + - @`; error bodies carry a code and request id, never stack traces.
- **Platform:** secrets validated at start-up (the API refuses weak or missing ones, `*_FILE` supported), rate limits, security headers, CORS allow-list, BFF forwards only an allow-list of path prefixes, Python services require a signed service token.
- **Known limits:** sandbox provider calls are not signed by a real counterparty; no SSO; dev MFA echo must stay off in production (the production overlay does this).

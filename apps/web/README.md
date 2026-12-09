# SupplySphere web (Next.js App Router + TypeScript + Tailwind)
- **One home per role** (`src/lib/auth/roles.ts`): procurement → Purchasing, supplier → My orders, warehouse → Inventory, planner → Production, quality → Quality, finance → Dashboard. `src/middleware.ts` sends a role away from pages it may not open.
- **Screens (A01):** dashboard (KPIs, supplier performance, ageing, yield, downtime), purchasing (create/submit/approve POs, suppliers), supplier portal, inventory (stock, ledger check, receipts, adjustment approval), production (MRP, work orders, BOMs), quality (inspections, holds, batch traceability), dispatch, scan, audit.
- Tokens live in httpOnly cookies; the browser talks to `/api/bff/*`, which adds the token and forwards only allow-listed API prefixes.
- Data: TanStack Query (`src/lib/queries.ts`); every mutation refreshes cached lists. Errors from the API (for example `INSUFFICIENT_STOCK`) are shown next to the action.
- Tests: `npm test` (unit). `scripts/smoke.py` runs the whole journey against a running stack; `e2e/journey.spec.ts` (Playwright) checks role landing pages.

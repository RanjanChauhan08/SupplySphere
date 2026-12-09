# Architecture (A02, A03, A07)

```
Browser ── Next.js (BFF, httpOnly cookies, allow-listed /api/bff/*) ── Express API ──┬── PostgreSQL (all state)
                                                                                    ├── Redis + BullMQ worker (outbox events, maintenance jobs)
                                                                                    └── FastAPI: mrp (8101), ops (8102), providers sandbox (8103)
```
The API is a modular monolith: `modules/supply/service.ts` (stock core, purchasing, receipts, adjustments), `production.ts` (BOM, work orders, quality, dispatch), `reporting.ts` (stock views, MRP, analytics, import/export, scan). Python services receive data in the request and are stateless; calls carry a short-lived service token and a timeout, and none is made inside a database transaction.

## Data model (ER summary)
- **Master data:** `units`, `warehouses`→`bins`, `user_warehouses`, `suppliers`(`user_id`), `items`.
- **Purchasing:** `purchase_orders`→`po_lines`; `goods_receipts` UNIQUE(po_id, delivery_note)→`goods_receipt_lines`.
- **Stock:** `batches` (quarantine/released/held/rejected), `stock_ledger` (append-only by trigger), `stock_balances` (CHECK qty ≥ 0, one row per item/warehouse/batch), `stock_adjustments`.
- **Production:** `boms`→`bom_lines` (one active BOM per item, partial unique index), `work_orders` (freeze `bom_id`), `material_reservations` (one per work order and item), `wo_consumptions`, `downtime_events`.
- **Quality and dispatch:** `inspections` (one pending per batch), `dispatches`→`dispatch_lines`, `dispatch_allocations` (batch-level, which gives traceability).
- **Platform:** `users`, `sessions`, `audit_events`, `outbox_events`, `failed_jobs`, `notifications`, `document_seq`.

## Stock integrity rules
1. Stock only changes through `postStock()`: one ledger row plus one balance update in the same transaction. Positive moves upsert; negative moves `UPDATE … qty = qty + delta` and a zero row count raises `INSUFFICIENT_STOCK`.
2. Available = released on-hand − active reservations. Held, quarantined and rejected stock is never available.
3. Any operation that touches several items first locks the item rows in id order (`FOR UPDATE`). Competing work orders therefore queue instead of over-allocating, and cannot deadlock.
4. Reservations are all-or-nothing per work order; start consumes FIFO from released batches, oldest first; a hold after reservation makes start fail with `RESERVED_STOCK_UNAVAILABLE` and issues nothing.
5. Units are converted through the `units` table (dimension + factor); mass to volume is refused. Quantities are rounded to 4 decimals and requirements round up.
6. `GET /stock/reconcile` compares every balance with the ledger sum.

## State machines (`lib/state.ts`)
PO: draft → submitted → approved → partially_received → received (cancelled before receipts). Work order: planned → released → in_progress → completed (cancel from planned/released). Batch: quarantine → released/rejected; released → held; held → released/rejected. Dispatch: draft → ready → shipped (cancel before shipping). Invalid moves return 409 `INVALID_TRANSITION`.

## Integrations (A08)
Approved POs enqueue an outbox event (`notify_supplier`, idempotency key `po-<id>`); shipping enqueues `book_shipment` (key `dsp-<id>`). A provider outage leaves the document intact with the booking pending; `retry-shipments` retries it. CSV import is all-or-nothing with per-row errors; CSV export neutralises formula injection; scan codes are `ITEM:`, `BATCH:`, `WH:`, `WO:`.

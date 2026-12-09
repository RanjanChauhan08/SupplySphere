/* eslint-disable @typescript-eslint/no-explicit-any -- request bodies are validated with zod by the validate() middleware first */
import express, { Router, type Request } from 'express';
import { z } from 'zod';
import { pool } from '../../db/pool.js';
import { AppError, notFound } from '../../lib/errors.js';
import { sendData } from '../../lib/http.js';
import { sendList } from '../../lib/list.js';
import { pageQuerySchema } from '../../lib/pagination.js';
import { permissionsFor, type Permission } from '../../lib/permissions.js';
import { idempotent } from '../../middleware/idempotency.js';
import { requirePermission } from '../../middleware/auth.js';
import { validate } from '../../middleware/validate.js';
import { isoDate, reason, shortText } from '../../lib/validation.js';
import { runMaintenance } from '../../jobs/processors.js';
import * as P from './production.js';
import * as R from './reporting.js';
import * as S from './service.js';

export const supplyRoutes = Router();
const ctx = (req: Request) => ({ actorId: req.auth!.userId, actorRole: req.scope!.role, requestId: req.requestId, ip: req.ip });
const guard = (p: Permission) => requirePermission(p);
const uuid = z.string().uuid();
const idParam = validate({ params: z.object({ id: uuid }) });
const b = (req: Request) => req.valid.body as any;
const qy = (req: Request) => req.valid.query as any;
const pid = (req: Request) => String(req.params.id);
const like = (s: string) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
const qty = z.number().positive().max(100_000_000);
const unit = z.string().regex(/^[a-z]{1,10}$/);
const sku = z.string().regex(/^[A-Z0-9-]{2,30}$/, 'Use 2-30 capital letters, digits or -.');
const code = z.string().regex(/^[A-Z0-9-]{2,20}$/, 'Use 2-20 capital letters, digits or -.');

// ---- profile, audit, jobs ---------------------------------------------------------------------------------------
supplyRoutes.get('/me', async (req, res) => {
  const { rows } = await pool.query(`SELECT id, email, full_name AS name, role, mfa_enabled FROM users WHERE id = $1`, [req.auth!.userId]);
  const warehouses = (await S.allowedWarehouses(pool, req.scope!)) ?? null;
  sendData(res, { ...rows[0], permissions: permissionsFor(req.scope!.role), warehouseIds: warehouses });
});
supplyRoutes.get('/audit', guard('audit:read'), validate({ query: pageQuerySchema.extend({ entityType: z.string().max(30).optional() }) }), async (req, res) => {
  const q = qy(req);
  await sendList(res, pool, `SELECT a.id, a.action, a.entity_type, a.entity_id, a.actor_role, a.after, a.request_id FROM audit_events a WHERE ($1::text IS NULL OR a.entity_type = $1)`, [q.entityType ?? null], 'a', q);
});
supplyRoutes.post('/jobs/:name/run', guard('jobs:run'), validate({ params: z.object({ name: z.enum(['low-stock-scan', 'release-orphan-reservations', 'retry-shipments']) }) }), async (req, res) => {
  sendData(res, await runMaintenance(String(req.params.name)));
});

// ---- reference data -------------------------------------------------------------------------------------------------
supplyRoutes.get('/warehouses', guard('inventory:read'), async (req, res) => {
  const allowed = await S.allowedWarehouses(pool, req.scope!);
  sendData(res, (await pool.query(`SELECT id, code, name, plant FROM warehouses WHERE active AND ($1::uuid[] IS NULL OR id = ANY($1)) ORDER BY code`, [allowed])).rows);
});
supplyRoutes.get('/units', guard('items:read'), async (_req, res) => sendData(res, (await pool.query('SELECT code, dimension, factor::float8 AS factor FROM units ORDER BY dimension, factor')).rows));
supplyRoutes.get('/units/convert', guard('items:read'), validate({ query: z.object({ qty: z.coerce.number().min(0).max(1e9), from: unit, to: unit }) }), async (req, res) => {
  const q = qy(req);
  sendData(res, { qty: q.qty, from: q.from, to: q.to, result: S.convert(await S.loadUnits(pool), q.qty, q.from, q.to) });
});

// ---- suppliers --------------------------------------------------------------------------------------------------------
supplyRoutes.get('/suppliers', guard('suppliers:read'), validate({ query: pageQuerySchema.extend({ q: z.string().trim().max(60).optional() }) }), async (req, res) => {
  const q = qy(req);
  await sendList(res, pool, `SELECT s.id, s.code, s.name, s.email, s.status FROM suppliers s WHERE ($1::text IS NULL OR s.name ILIKE $1 OR s.code ILIKE $1)`, [q.q ? like(q.q) : null], 's', q);
});
supplyRoutes.post('/suppliers', guard('suppliers:manage'), validate({ body: z.object({ code, name: shortText(120), email: z.string().email().max(120).optional() }) }), async (req, res) => sendData(res, await S.createSupplier(ctx(req), b(req)), 201));
supplyRoutes.post('/suppliers/:id/suspend', guard('suppliers:manage'), idParam, async (req, res) => sendData(res, await S.setSupplierStatus(ctx(req), pid(req), 'suspended')));
supplyRoutes.post('/suppliers/:id/activate', guard('suppliers:manage'), idParam, async (req, res) => sendData(res, await S.setSupplierStatus(ctx(req), pid(req), 'active')));

// ---- items, import / export ------------------------------------------------------------------------------------------------
const itemFields = { name: shortText(120), unitCost: z.number().min(0).max(10_000_000), reorderPoint: z.number().min(0).max(100_000_000), leadTimeDays: z.number().int().min(0).max(365), inspectOnReceipt: z.boolean() };
supplyRoutes.get('/items', guard('items:read'), validate({ query: pageQuerySchema.extend({ q: z.string().trim().max(60).optional(), kind: z.enum(['raw', 'finished']).optional() }) }), async (req, res) => {
  const q = qy(req);
  await sendList(res, pool, `SELECT i.id, i.sku, i.name, i.kind, i.base_unit, i.unit_cost::float8 AS unit_cost, i.reorder_point::float8 AS reorder_point, i.lead_time_days, i.inspect_on_receipt, i.active,
      COALESCE((SELECT sum(sb.qty) FROM stock_balances sb JOIN batches b ON b.id = sb.batch_id WHERE sb.item_id = i.id AND b.quality_status = 'released'), 0)::float8 AS released_stock
    FROM items i WHERE i.active AND ($1::text IS NULL OR i.sku ILIKE $1 OR i.name ILIKE $1) AND ($2::text IS NULL OR i.kind = $2)`, [q.q ? like(q.q) : null, q.kind ?? null], 'i', q);
});
supplyRoutes.get('/items/:id', guard('items:read'), idParam, async (req, res) => sendData(res, await S.itemDetail(req.scope!, pid(req))));
supplyRoutes.post('/items', guard('items:manage'), validate({ body: z.object({ sku, kind: z.enum(['raw', 'finished']), baseUnit: unit, ...itemFields }).partial({ unitCost: true, reorderPoint: true, leadTimeDays: true, inspectOnReceipt: true }) }), async (req, res) => sendData(res, await S.createItem(ctx(req), b(req)), 201));
supplyRoutes.patch('/items/:id', guard('items:manage'), validate({ params: z.object({ id: uuid }), body: z.object({ ...itemFields, active: z.boolean() }).partial().strict() }), async (req, res) => sendData(res, await S.updateItem(ctx(req), pid(req), b(req))));
supplyRoutes.post('/imports/items', guard('data:import'), express.text({ type: ['text/csv', 'text/plain'], limit: '1mb' }), async (req, res) => {
  if (typeof req.body !== 'string') throw new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send the file as text/csv.');
  sendData(res, await R.importItemsCsv(ctx(req), req.body), 201);
});
supplyRoutes.get('/exports/stock.csv', guard('data:export'), async (req, res) => {
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="stock.csv"');
  res.send(await R.exportStockCsv(req.scope!));
});

// ---- purchase orders --------------------------------------------------------------------------------------------------
supplyRoutes.get('/purchase-orders', guard('po:read'), validate({ query: pageQuerySchema.extend({ status: z.enum(['draft', 'submitted', 'approved', 'partially_received', 'received', 'cancelled']).optional() }) }), async (req, res) => {
  const q = qy(req);
  const supplierId = await S.supplierIdOf(pool, req.scope!);
  await sendList(res, pool, `SELECT p.id, p.number, p.status, p.total::float8 AS total, p.supplier_ack_at, p.supplier_ref, s.name AS supplier_name FROM purchase_orders p JOIN suppliers s ON s.id = p.supplier_id
    WHERE ($1::text IS NULL OR p.status = $1) AND ($2::uuid IS NULL OR p.supplier_id = $2) AND ($2::uuid IS NOT NULL OR true)`, [q.status ?? null, supplierId], 'p', q);
});
supplyRoutes.get('/purchase-orders/:id', guard('po:read'), idParam, async (req, res) => sendData(res, await S.purchaseOrderDetail(req.scope!, pid(req))));
supplyRoutes.post('/purchase-orders', guard('po:manage'), idempotent, validate({ body: z.object({ supplierId: uuid, notes: z.string().trim().max(500).optional(), lines: z.array(z.object({ itemId: uuid, qty, unit, unitPrice: z.number().min(0).max(10_000_000), expectedDate: isoDate.optional() })).min(1).max(50) }) }), async (req, res) => sendData(res, await S.createPurchaseOrder(ctx(req), b(req)), 201));
supplyRoutes.post('/purchase-orders/:id/submit', guard('po:manage'), idParam, async (req, res) => sendData(res, await S.submitPo(ctx(req), pid(req))));
supplyRoutes.post('/purchase-orders/:id/cancel', guard('po:manage'), idParam, async (req, res) => sendData(res, await S.cancelPo(ctx(req), pid(req))));
supplyRoutes.post('/purchase-orders/:id/close', guard('po:manage'), idParam, async (req, res) => sendData(res, await S.closePo(ctx(req), pid(req))));
supplyRoutes.post('/purchase-orders/:id/approve', guard('po:approve'), idParam, async (req, res) => sendData(res, await S.approvePo(ctx(req), req.scope!, pid(req))));
supplyRoutes.post('/purchase-orders/:id/acknowledge', guard('po:acknowledge'), idParam, async (req, res) => sendData(res, await S.acknowledgePo(ctx(req), req.scope!, pid(req))));
supplyRoutes.post('/purchase-orders/:id/notify-supplier', guard('po:manage'), idParam, async (req, res) => sendData(res, await S.notifySupplier(pid(req))));

// ---- goods receipt ----------------------------------------------------------------------------------------------------
supplyRoutes.get('/goods-receipts', guard('receipts:read'), validate({ query: pageQuerySchema }), async (req, res) => {
  const allowed = await S.allowedWarehouses(pool, req.scope!);
  await sendList(res, pool, `SELECT r.id, r.delivery_note, p.number AS po_number, w.code AS warehouse, (SELECT count(*)::int FROM goods_receipt_lines l WHERE l.receipt_id = r.id) AS lines
    FROM goods_receipts r JOIN purchase_orders p ON p.id = r.po_id JOIN warehouses w ON w.id = r.warehouse_id WHERE ($1::uuid[] IS NULL OR r.warehouse_id = ANY($1))`, [allowed], 'r', qy(req));
});
supplyRoutes.post('/goods-receipts', guard('receipts:create'), idempotent, validate({ body: z.object({ poId: uuid, deliveryNote: shortText(60), warehouseId: uuid, lines: z.array(z.object({ poLineId: uuid, qty, unit, batchNo: z.string().regex(/^[A-Za-z0-9._-]{1,40}$/).optional() })).min(1).max(50) }) }), async (req, res) => sendData(res, await S.createReceipt(ctx(req), req.scope!, b(req)), 201));

// ---- stock, batches, adjustments --------------------------------------------------------------------------------------
supplyRoutes.get('/stock', guard('inventory:read'), validate({ query: z.object({ warehouseId: uuid.optional(), q: z.string().trim().max(60).optional() }) }), async (req, res) => sendData(res, await R.stockSummary(req.scope!, { warehouseId: qy(req).warehouseId, search: qy(req).q })));
supplyRoutes.get('/stock/ledger', guard('inventory:read'), validate({ query: z.object({ itemId: uuid.optional(), warehouseId: uuid.optional(), limit: z.coerce.number().int().min(1).max(200).default(50), beforeId: z.coerce.number().int().positive().optional() }) }), async (req, res) => sendData(res, await R.stockLedger(req.scope!, qy(req))));
supplyRoutes.get('/stock/reconcile', guard('inventory:read'), async (_req, res) => sendData(res, await S.reconcileStock()));
supplyRoutes.get('/batches', guard('quality:read'), validate({ query: pageQuerySchema.extend({ status: z.enum(['quarantine', 'released', 'held', 'rejected']).optional(), itemId: uuid.optional() }) }), async (req, res) => {
  const q = qy(req);
  await sendList(res, pool, `SELECT b.id, b.item_id, b.batch_no, b.source, b.quality_status, b.hold_reason, i.sku, i.name, 'BATCH:' || i.sku || ':' || b.batch_no AS scan_code,
      COALESCE((SELECT sum(sb.qty) FROM stock_balances sb WHERE sb.batch_id = b.id), 0)::float8 AS qty FROM batches b JOIN items i ON i.id = b.item_id
    WHERE ($1::text IS NULL OR b.quality_status = $1) AND ($2::uuid IS NULL OR b.item_id = $2)`, [q.status ?? null, q.itemId ?? null], 'b', q);
});
supplyRoutes.get('/batches/:id/trace', guard('quality:read'), idParam, async (req, res) => sendData(res, await P.traceBatch(pid(req))));
supplyRoutes.post('/batches/:id/hold', guard('quality:decide'), validate({ params: z.object({ id: uuid }), body: z.object({ reason }) }), async (req, res) => sendData(res, await P.holdBatch(ctx(req), pid(req), b(req).reason)));
supplyRoutes.post('/batches/:id/release', guard('quality:decide'), idParam, async (req, res) => sendData(res, await P.releaseBatch(ctx(req), pid(req))));
supplyRoutes.post('/batches/:id/reject', guard('quality:decide'), validate({ params: z.object({ id: uuid }), body: z.object({ reason }) }), async (req, res) => sendData(res, await P.rejectBatch(ctx(req), pid(req), b(req).reason)));
supplyRoutes.get('/stock-adjustments', guard('inventory:read'), validate({ query: pageQuerySchema.extend({ status: z.enum(['pending', 'approved', 'rejected']).optional() }) }), async (req, res) => {
  const q = qy(req);
  const allowed = await S.allowedWarehouses(pool, req.scope!);
  await sendList(res, pool, `SELECT a.id, i.sku, b.batch_no, w.code AS warehouse, a.qty_delta::float8 AS qty_delta, a.value::float8 AS value, a.reason, a.status, a.requested_by
    FROM stock_adjustments a JOIN items i ON i.id = a.item_id JOIN batches b ON b.id = a.batch_id JOIN warehouses w ON w.id = a.warehouse_id
    WHERE ($1::text IS NULL OR a.status = $1) AND ($2::uuid[] IS NULL OR a.warehouse_id = ANY($2))`, [q.status ?? null, allowed], 'a', q);
});
supplyRoutes.post('/stock-adjustments', guard('adjustments:request'), validate({ body: z.object({ itemId: uuid, warehouseId: uuid, batchId: uuid, qtyDelta: z.number().refine((v) => v !== 0, 'Cannot be zero.').refine((v) => Math.abs(v) <= 100_000_000, 'Too large.'), reason: z.string().trim().min(5).max(300) }) }), async (req, res) => sendData(res, await S.requestAdjustment(ctx(req), req.scope!, b(req)), 201));
supplyRoutes.post('/stock-adjustments/:id/approve', guard('adjustments:approve'), idParam, async (req, res) => sendData(res, await S.decideAdjustment(ctx(req), pid(req), true)));
supplyRoutes.post('/stock-adjustments/:id/reject', guard('adjustments:approve'), idParam, async (req, res) => sendData(res, await S.decideAdjustment(ctx(req), pid(req), false)));

// ---- BOMs, work orders -----------------------------------------------------------------------------------------------------
supplyRoutes.get('/boms', guard('bom:read'), validate({ query: pageQuerySchema.extend({ status: z.enum(['draft', 'active', 'retired']).optional() }) }), async (req, res) => {
  const q = qy(req);
  await sendList(res, pool, `SELECT b.id, b.version, b.status, b.output_qty::float8 AS output_qty, i.sku, i.name, (SELECT count(*)::int FROM bom_lines l WHERE l.bom_id = b.id) AS components FROM boms b JOIN items i ON i.id = b.item_id WHERE ($1::text IS NULL OR b.status = $1)`, [q.status ?? null], 'b', q);
});
supplyRoutes.get('/boms/:id', guard('bom:read'), idParam, async (req, res) => sendData(res, await P.getBom(pid(req))));
supplyRoutes.get('/boms/:id/requirements', guard('bom:read'), validate({ params: z.object({ id: uuid }), query: z.object({ qty: z.coerce.number().positive().max(1e8) }) }), async (req, res) => sendData(res, await P.bomRequirements(pid(req), qy(req).qty)));
supplyRoutes.post('/boms', guard('bom:manage'), validate({ body: z.object({ itemId: uuid, outputQty: qty, lines: z.array(z.object({ componentId: uuid, qty, unit, scrapPct: z.number().min(0).max(50).optional() })).min(1).max(100) }) }), async (req, res) => sendData(res, await P.createBom(ctx(req), b(req)), 201));
supplyRoutes.post('/boms/:id/validate', guard('bom:manage'), idParam, async (req, res) => sendData(res, await P.validateBomById(pid(req))));
supplyRoutes.post('/boms/:id/activate', guard('bom:manage'), idParam, async (req, res) => sendData(res, await P.activateBom(ctx(req), pid(req))));

const woStatus = z.enum(['planned', 'released', 'in_progress', 'completed', 'cancelled']);
supplyRoutes.get('/work-orders', guard('wo:read'), validate({ query: pageQuerySchema.extend({ status: woStatus.optional() }) }), async (req, res) => {
  const q = qy(req);
  const allowed = await S.allowedWarehouses(pool, req.scope!);
  await sendList(res, pool, `SELECT w.id, w.number, w.status, w.qty::float8 AS qty, w.output_qty::float8 AS output_qty, w.due_date, i.sku, i.name, wh.code AS warehouse FROM work_orders w JOIN items i ON i.id = w.item_id JOIN warehouses wh ON wh.id = w.warehouse_id
    WHERE ($1::text IS NULL OR w.status = $1) AND ($2::uuid[] IS NULL OR w.warehouse_id = ANY($2))`, [q.status ?? null, allowed], 'w', q);
});
supplyRoutes.get('/work-orders/:id', guard('wo:read'), idParam, async (req, res) => sendData(res, await P.workOrderDetail(req.scope!, pid(req))));
supplyRoutes.post('/work-orders', guard('wo:manage'), idempotent, validate({ body: z.object({ itemId: uuid, qty, warehouseId: uuid, dueDate: isoDate.optional() }) }), async (req, res) => sendData(res, await P.createWorkOrder(ctx(req), req.scope!, b(req)), 201));
supplyRoutes.post('/work-orders/:id/release', guard('wo:manage'), idParam, async (req, res) => sendData(res, await P.releaseWorkOrder(ctx(req), req.scope!, pid(req))));
supplyRoutes.post('/work-orders/:id/cancel', guard('wo:manage'), idParam, async (req, res) => sendData(res, await P.cancelWorkOrder(ctx(req), req.scope!, pid(req))));
supplyRoutes.post('/work-orders/:id/start', guard('wo:execute'), idParam, async (req, res) => sendData(res, await P.issueMaterials(ctx(req), req.scope!, pid(req))));
supplyRoutes.post('/work-orders/:id/complete', guard('wo:execute'), validate({ params: z.object({ id: uuid }), body: z.object({ outputQty: qty, batchNo: z.string().regex(/^[A-Za-z0-9._-]{1,40}$/).optional() }) }), async (req, res) => sendData(res, await P.completeWorkOrder(ctx(req), req.scope!, pid(req), b(req))));

// ---- quality, dispatch -----------------------------------------------------------------------------------------------------------
supplyRoutes.get('/inspections', guard('quality:read'), validate({ query: pageQuerySchema.extend({ status: z.enum(['pending', 'passed', 'failed']).optional() }) }), async (req, res) => {
  const q = qy(req);
  await sendList(res, pool, `SELECT n.id, n.kind, n.status, n.notes, b.id AS batch_id, b.batch_no, b.quality_status, i.sku, i.name FROM inspections n JOIN batches b ON b.id = n.batch_id JOIN items i ON i.id = b.item_id WHERE ($1::text IS NULL OR n.status = $1)`, [q.status ?? null], 'n', q);
});
supplyRoutes.post('/inspections/:id/decision', guard('quality:decide'), validate({ params: z.object({ id: uuid }), body: z.object({ result: z.enum(['passed', 'failed']), notes: z.string().trim().max(500).optional() }) }), async (req, res) => sendData(res, await P.decideInspection(ctx(req), pid(req), b(req))));

supplyRoutes.get('/dispatches', guard('dispatch:read'), validate({ query: pageQuerySchema.extend({ status: z.enum(['draft', 'ready', 'shipped', 'cancelled']).optional() }) }), async (req, res) => {
  const q = qy(req);
  const allowed = await S.allowedWarehouses(pool, req.scope!);
  await sendList(res, pool, `SELECT d.id, d.number, d.customer, d.status, d.carrier, d.shipment_status, d.tracking_no, w.code AS warehouse FROM dispatches d JOIN warehouses w ON w.id = d.warehouse_id
    WHERE ($1::text IS NULL OR d.status = $1) AND ($2::uuid[] IS NULL OR d.warehouse_id = ANY($2))`, [q.status ?? null, allowed], 'd', q);
});
supplyRoutes.get('/dispatches/:id', guard('dispatch:read'), idParam, async (req, res) => sendData(res, await P.dispatchDetail(req.scope!, pid(req))));
supplyRoutes.post('/dispatches', guard('dispatch:manage'), idempotent, validate({ body: z.object({ customer: shortText(120), warehouseId: uuid, carrier: z.string().regex(/^[a-z-]{3,30}$/).optional(), lines: z.array(z.object({ itemId: uuid, qty })).min(1).max(50) }) }), async (req, res) => sendData(res, await P.createDispatch(ctx(req), req.scope!, b(req)), 201));
supplyRoutes.post('/dispatches/:id/ready', guard('dispatch:manage'), idParam, async (req, res) => sendData(res, await P.markDispatchReady(ctx(req), req.scope!, pid(req))));
supplyRoutes.post('/dispatches/:id/ship', guard('dispatch:ship'), idParam, async (req, res) => sendData(res, await P.shipDispatch(ctx(req), req.scope!, pid(req))));
supplyRoutes.post('/dispatches/:id/cancel', guard('dispatch:manage'), idParam, async (req, res) => sendData(res, await P.cancelDispatch(ctx(req), req.scope!, pid(req))));

// ---- planning, analytics, downtime, scan -------------------------------------------------------------------------------------
supplyRoutes.post('/planning/mrp', guard('planning:read'), validate({ body: z.object({ horizonDays: z.number().int().min(1).max(180).default(14), capacityUnitsPerDay: z.number().min(0).max(1e7).default(0) }) }), async (req, res) => sendData(res, await R.runMrp(b(req))));
supplyRoutes.get('/analytics/overview', guard('analytics:read'), async (_req, res) => sendData(res, await R.analyticsOverview()));
supplyRoutes.post('/downtime', guard('downtime:record'), validate({ body: z.object({ workCenter: shortText(40), reason: shortText(80), minutes: z.number().positive().max(1440) }) }), async (req, res) => sendData(res, await R.recordDowntime(ctx(req), b(req)), 201));
supplyRoutes.post('/scan', guard('scan:use'), validate({ body: z.object({ code: z.string().trim().min(3).max(100) }) }), async (req, res) => sendData(res, await R.scan(req.scope!, b(req).code)));
supplyRoutes.use((_req, _res, next) => next(notFound('Route')));

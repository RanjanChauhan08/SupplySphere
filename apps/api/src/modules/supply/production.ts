/* eslint-disable @typescript-eslint/no-explicit-any -- rows from pg; inputs are validated with zod at the boundary */
/** BOMs, work orders (reserve, issue, complete), quality (inspections, holds), batch traceability and dispatch. */
import { pool, type Db } from '../../db/pool.js';
import { withTransaction } from '../../db/tx.js';
import { recordAudit } from '../../lib/audit.js';
import { AppError, conflict, notFound, unprocessable } from '../../lib/errors.js';
import { reservationOutcomes } from '../../lib/metrics.js';
import { emit } from '../../lib/outbox.js';
import type { Scope } from '../../lib/scope.js';
import { assertTransition, BATCH, BOM, DISPATCH, WORK_ORDER } from '../../lib/state.js';
import { allocateFifo, assertWarehouse, availableStock, bookShipment, convert, EPS, loadUnits, lockItems, nextNumber, postStock, r4, up4, type Ctx, type UnitMap } from './service.js';

// ---- BOM -------------------------------------------------------------------------------------------------------------
/** Pure: component quantities (in each component's base unit, rounded UP so we never under-reserve) for a work-order quantity. */
export function explodeBom(bom: { outputQty: number; lines: { componentId: string; qtyBase: number; scrapPct: number }[] }, woQty: number) {
  return bom.lines.map((l) => ({ componentId: l.componentId, required: up4((l.qtyBase * (1 + l.scrapPct / 100) * woQty) / bom.outputQty) }));
}
async function bomWithLines(db: Db, id: string) {
  const bom = (await db.query(`SELECT b.id, b.item_id, b.version, b.status, b.output_qty::float8 AS output_qty, i.sku, i.name, i.kind FROM boms b JOIN items i ON i.id = b.item_id WHERE b.id = $1`, [id])).rows[0];
  if (!bom) throw notFound('BOM');
  const lines = (await db.query(
    `SELECT l.component_id, c.sku, c.name, c.kind, c.active, c.base_unit, l.qty::float8 AS qty, l.unit, l.scrap_pct::float8 AS scrap_pct FROM bom_lines l JOIN items c ON c.id = l.component_id WHERE l.bom_id = $1 ORDER BY c.sku`, [id])).rows;
  return { ...bom, lines };
}
export const getBom = (id: string) => bomWithLines(pool, id);
export async function createBom(ctx: Ctx, b: { itemId: string; outputQty: number; lines: { componentId: string; qty: number; unit: string; scrapPct?: number }[] }) {
  return withTransaction(async (db) => {
    const item = (await db.query('SELECT kind FROM items WHERE id = $1 FOR UPDATE', [b.itemId])).rows[0];
    if (!item) throw notFound('Item');
    if (item.kind !== 'finished') throw unprocessable('NOT_FINISHED', 'A BOM can only be defined for a finished item.');
    const ids = b.lines.map((l) => l.componentId);
    if (new Set(ids).size !== ids.length) throw unprocessable('DUPLICATE_COMPONENT', 'A component can appear only once in a BOM.');
    const version = (await db.query('SELECT COALESCE(max(version), 0) + 1 AS v FROM boms WHERE item_id = $1', [b.itemId])).rows[0].v;
    const bom = (await db.query(`INSERT INTO boms (item_id, version, output_qty, created_by) VALUES ($1,$2,$3,$4) RETURNING id`, [b.itemId, version, b.outputQty, ctx.actorId])).rows[0];
    for (const l of b.lines) {
      try {
        await db.query(`INSERT INTO bom_lines (bom_id, component_id, qty, unit, scrap_pct) VALUES ($1,$2,$3,$4,$5)`, [bom.id, l.componentId, l.qty, l.unit, l.scrapPct ?? 0]);
      } catch (e: any) {
        if (e?.code === '23503') throw unprocessable('UNKNOWN_REFERENCE', 'A component or unit does not exist.');
        throw e;
      }
    }
    await recordAudit(db, ctx, { action: 'bom.create', entityType: 'bom', entityId: bom.id, after: { itemId: b.itemId, version } });
    return bomWithLines(db, bom.id);
  });
}
/** Validation rules a BOM must satisfy before it can drive production. Returns every problem, not just the first. */
export async function validateBom(db: Db, id: string, units?: UnitMap) {
  const bom = await bomWithLines(db, id);
  const u = units ?? (await loadUnits(db));
  const issues: string[] = [];
  if (bom.kind !== 'finished') issues.push('The BOM item is not a finished item.');
  if (bom.lines.length === 0) issues.push('The BOM has no components.');
  for (const l of bom.lines) {
    if (l.component_id === bom.item_id) issues.push(`${l.sku} cannot be a component of itself.`);
    if (l.kind !== 'raw') issues.push(`${l.sku} is not a raw material.`);
    if (!l.active) issues.push(`${l.sku} is inactive.`);
    try { convert(u, l.qty, l.unit, l.base_unit); } catch (e) { issues.push(`${l.sku}: ${(e as AppError).message}`); }
  }
  return { valid: issues.length === 0, issues, bom };
}
export const validateBomById = async (id: string) => { const r = await validateBom(pool, id); return { valid: r.valid, issues: r.issues }; };
export async function activateBom(ctx: Ctx, id: string) {
  return withTransaction(async (db) => {
    const bom = (await db.query('SELECT id, item_id, status FROM boms WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!bom) throw notFound('BOM');
    assertTransition(BOM, 'BOM', bom.status, 'active');
    await db.query('SELECT id FROM items WHERE id = $1 FOR UPDATE', [bom.item_id]);
    const v = await validateBom(db, id);
    if (!v.valid) throw unprocessable('BOM_INVALID', 'The BOM cannot be activated.', { issues: v.issues });
    await db.query(`UPDATE boms SET status = 'retired' WHERE item_id = $1 AND status = 'active'`, [bom.item_id]); // work orders keep their frozen version
    await db.query(`UPDATE boms SET status = 'active' WHERE id = $1`, [id]);
    await recordAudit(db, ctx, { action: 'bom.activate', entityType: 'bom', entityId: id });
    return bomWithLines(db, id);
  });
}
export async function bomRequirements(id: string, qty: number) {
  const bom = await bomWithLines(pool, id);
  const u = await loadUnits(pool);
  const lines = bom.lines.map((l: any) => ({ componentId: l.component_id, sku: l.sku, qtyBase: convert(u, l.qty, l.unit, l.base_unit), scrapPct: l.scrap_pct }));
  const req = explodeBom({ outputQty: bom.output_qty, lines }, qty);
  return { bomId: id, itemSku: bom.sku, qty, requirements: req.map((r) => ({ ...r, sku: lines.find((l: any) => l.componentId === r.componentId)!.sku })) };
}

// ---- work orders ---------------------------------------------------------------------------------------------------
async function lockWo(db: Db, scope: Scope, id: string) {
  const wo = (await db.query('SELECT * FROM work_orders WHERE id = $1 FOR UPDATE', [id])).rows[0];
  if (!wo) throw notFound('Work order');
  await assertWarehouse(db, scope, wo.warehouse_id);
  return wo;
}
async function requirementsFor(db: Db, wo: any) {
  const bom = await bomWithLines(db, wo.bom_id);
  const u = await loadUnits(db);
  const lines = bom.lines.map((l: any) => ({ componentId: l.component_id, sku: l.sku, qtyBase: convert(u, l.qty, l.unit, l.base_unit), scrapPct: l.scrap_pct }));
  return explodeBom({ outputQty: bom.output_qty, lines }, Number(wo.qty)).map((r) => ({ ...r, sku: lines.find((l: any) => l.componentId === r.componentId)!.sku }));
}
export async function createWorkOrder(ctx: Ctx, scope: Scope, b: { itemId: string; qty: number; warehouseId: string; dueDate?: string }) {
  return withTransaction(async (db) => {
    await assertWarehouse(db, scope, b.warehouseId);
    const bom = (await db.query(`SELECT id FROM boms WHERE item_id = $1 AND status = 'active'`, [b.itemId])).rows[0];
    if (!bom) throw conflict('NO_ACTIVE_BOM', 'This item has no active BOM, so it cannot be produced.');
    const number = await nextNumber(db, 'WO');
    const wo = (await db.query(`INSERT INTO work_orders (number, item_id, bom_id, qty, warehouse_id, due_date, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [number, b.itemId, bom.id, b.qty, b.warehouseId, b.dueDate ?? null, ctx.actorId])).rows[0];
    await recordAudit(db, ctx, { action: 'wo.create', entityType: 'work_order', entityId: wo.id, after: { number, qty: b.qty } });
    return wo;
  });
}
/**
 * Release = reserve all materials or none. The component item rows are locked in id order first, so two work orders competing for
 * the same raw material are serialised: the second one sees the first one's reservation and gets a shortage report, never an over-allocation.
 */
export async function releaseWorkOrder(ctx: Ctx, scope: Scope, id: string) {
  return withTransaction(async (db) => {
    const wo = await lockWo(db, scope, id);
    assertTransition(WORK_ORDER, 'work order', wo.status, 'released');
    const req = await requirementsFor(db, wo);
    await lockItems(db, req.map((r) => r.componentId));
    const shortages: any[] = [];
    for (const r of req) {
      const available = await availableStock(db, r.componentId, wo.warehouse_id);
      if (available + EPS < r.required) shortages.push({ itemId: r.componentId, sku: r.sku, required: r.required, available: Math.max(0, available), shortBy: r4(r.required - Math.max(0, available)) });
    }
    if (shortages.length) {
      reservationOutcomes.inc({ outcome: 'insufficient' });
      throw conflict('INSUFFICIENT_STOCK', 'Not enough available material to release this work order. Nothing was reserved.', { shortages });
    }
    for (const r of req) await db.query(`INSERT INTO material_reservations (work_order_id, item_id, warehouse_id, qty) VALUES ($1,$2,$3,$4)`, [id, r.componentId, wo.warehouse_id, r.required]);
    const { rows } = await db.query(`UPDATE work_orders SET status = 'released' WHERE id = $1 AND status = 'planned' RETURNING *`, [id]);
    reservationOutcomes.inc({ outcome: 'reserved' });
    await recordAudit(db, ctx, { action: 'wo.release', entityType: 'work_order', entityId: id, after: { reserved: req.length } });
    return rows[0];
  });
}
/** Start production: consume the reserved materials from released batches (FIFO) and record which batch went into which order. */
export async function issueMaterials(ctx: Ctx, scope: Scope, id: string) {
  return withTransaction(async (db) => {
    const wo = await lockWo(db, scope, id);
    assertTransition(WORK_ORDER, 'work order', wo.status, 'in_progress');
    const res = (await db.query(`SELECT id, item_id, qty::float8 AS qty FROM material_reservations WHERE work_order_id = $1 AND status = 'active' ORDER BY item_id`, [id])).rows;
    await lockItems(db, res.map((r: any) => r.item_id));
    for (const r of res) {
      let used;
      try {
        used = await allocateFifo(db, { itemId: r.item_id, warehouseId: wo.warehouse_id, qty: r.qty, kind: 'issue', refType: 'work_order', refId: id, userId: ctx.actorId });
      } catch (e) {
        if ((e as AppError).code === 'INSUFFICIENT_STOCK') throw conflict('RESERVED_STOCK_UNAVAILABLE', 'Reserved material is no longer usable (a batch was put on hold or rejected). Nothing was issued.', { itemId: r.item_id });
        throw e;
      }
      for (const u of used) await db.query(`INSERT INTO wo_consumptions (work_order_id, item_id, batch_id, warehouse_id, qty) VALUES ($1,$2,$3,$4,$5)`, [id, r.item_id, u.batchId, wo.warehouse_id, u.qty]);
      await db.query(`UPDATE material_reservations SET status = 'consumed' WHERE id = $1`, [r.id]);
    }
    const { rows } = await db.query(`UPDATE work_orders SET status = 'in_progress', started_at = now() WHERE id = $1 AND status = 'released' RETURNING *`, [id]);
    await recordAudit(db, ctx, { action: 'wo.start', entityType: 'work_order', entityId: id });
    return rows[0];
  });
}
/** Output receipt: creates a production batch in quarantine with a pending final inspection (it cannot be dispatched until quality releases it). */
export async function completeWorkOrder(ctx: Ctx, scope: Scope, id: string, b: { outputQty: number; batchNo?: string }) {
  return withTransaction(async (db) => {
    const wo = await lockWo(db, scope, id);
    assertTransition(WORK_ORDER, 'work order', wo.status, 'completed');
    if (b.outputQty > Number(wo.qty) * 1.1 + EPS) throw unprocessable('OUTPUT_TOO_HIGH', `Output ${b.outputQty} is more than 110% of the planned ${wo.qty}.`);
    const batchNo = b.batchNo ?? `${wo.number}-OUT`;
    let batch;
    try {
      batch = (await db.query(`INSERT INTO batches (item_id, batch_no, source, work_order_id, quality_status) VALUES ($1,$2,'production',$3,'quarantine') RETURNING id, batch_no`, [wo.item_id, batchNo, id])).rows[0];
    } catch (e: any) {
      if (e?.code === '23505') throw conflict('BATCH_EXISTS', `Batch ${batchNo} already exists.`);
      throw e;
    }
    await db.query(`INSERT INTO inspections (batch_id, kind) VALUES ($1,'final')`, [batch.id]);
    await postStock(db, { itemId: wo.item_id, warehouseId: wo.warehouse_id, batchId: batch.id, delta: b.outputQty, kind: 'output', refType: 'work_order', refId: id, userId: ctx.actorId });
    const { rows } = await db.query(`UPDATE work_orders SET status = 'completed', completed_at = now(), output_qty = $2, output_batch_id = $3 WHERE id = $1 AND status = 'in_progress' RETURNING *`, [id, b.outputQty, batch.id]);
    await recordAudit(db, ctx, { action: 'wo.complete', entityType: 'work_order', entityId: id, after: { outputQty: b.outputQty, batchNo } });
    return { ...rows[0], outputBatchNo: batch.batch_no };
  });
}
export async function cancelWorkOrder(ctx: Ctx, scope: Scope, id: string) {
  return withTransaction(async (db) => {
    const wo = await lockWo(db, scope, id);
    assertTransition(WORK_ORDER, 'work order', wo.status, 'cancelled'); // an order already in progress has consumed material and cannot be cancelled
    await db.query(`UPDATE material_reservations SET status = 'released' WHERE work_order_id = $1 AND status = 'active'`, [id]);
    const { rows } = await db.query(`UPDATE work_orders SET status = 'cancelled' WHERE id = $1 RETURNING *`, [id]);
    await recordAudit(db, ctx, { action: 'wo.cancel', entityType: 'work_order', entityId: id });
    return rows[0];
  });
}
export async function workOrderDetail(scope: Scope, id: string) {
  const wo = (await pool.query(`SELECT w.id, w.number, w.status, w.qty::float8 AS qty, w.output_qty::float8 AS output_qty, w.due_date, w.bom_id, w.warehouse_id, w.output_batch_id, w.started_at, w.completed_at, w.created_at, i.sku, i.name, wh.code AS warehouse
      FROM work_orders w JOIN items i ON i.id = w.item_id JOIN warehouses wh ON wh.id = w.warehouse_id WHERE w.id = $1`, [id])).rows[0];
  if (!wo) throw notFound('Work order');
  await assertWarehouse(pool, scope, wo.warehouse_id).catch(() => { throw notFound('Work order'); });
  const requirements = await requirementsFor(pool, { ...wo });
  const reservations = (await pool.query(`SELECT r.item_id, i.sku, r.qty::float8 AS qty, r.status FROM material_reservations r JOIN items i ON i.id = r.item_id WHERE r.work_order_id = $1 ORDER BY i.sku`, [id])).rows;
  const consumptions = (await pool.query(`SELECT c.item_id, i.sku, b.batch_no, c.qty::float8 AS qty FROM wo_consumptions c JOIN items i ON i.id = c.item_id JOIN batches b ON b.id = c.batch_id WHERE c.work_order_id = $1 ORDER BY i.sku, b.batch_no`, [id])).rows;
  const availability = wo.status === 'planned' ? await Promise.all(requirements.map(async (r) => ({ sku: r.sku, required: r.required, available: Math.max(0, await availableStock(pool, r.componentId, wo.warehouse_id)) }))) : [];
  return { ...wo, requirements, reservations, consumptions, availability };
}

// ---- quality -----------------------------------------------------------------------------------------------------
async function lockBatch(db: Db, id: string) {
  const b = (await db.query('SELECT * FROM batches WHERE id = $1 FOR UPDATE', [id])).rows[0];
  if (!b) throw notFound('Batch');
  return b;
}
export async function decideInspection(ctx: Ctx, id: string, b: { result: 'passed' | 'failed'; notes?: string }) {
  return withTransaction(async (db) => {
    const insp = (await db.query('SELECT * FROM inspections WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!insp) throw notFound('Inspection');
    if (insp.status !== 'pending') throw conflict('ALREADY_DECIDED', 'This inspection has already been decided.');
    const batch = await lockBatch(db, insp.batch_id);
    const to = b.result === 'passed' ? 'released' : 'rejected';
    assertTransition(BATCH, 'batch', batch.quality_status, to);
    await db.query(`UPDATE batches SET quality_status = $2 WHERE id = $1`, [batch.id, to]);
    const { rows } = await db.query(`UPDATE inspections SET status = $2, notes = $3, inspector_id = $4, decided_at = now() WHERE id = $1 RETURNING *`, [id, b.result, b.notes ?? null, ctx.actorId]);
    await recordAudit(db, ctx, { action: `inspection.${b.result}`, entityType: 'batch', entityId: batch.id, before: { status: batch.quality_status }, after: { status: to } });
    return rows[0];
  });
}
/** Quality hold: a released batch becomes unusable immediately (excluded from availability, issue and dispatch). */
export async function holdBatch(ctx: Ctx, id: string, reason: string) {
  return withTransaction(async (db) => {
    const batch = await lockBatch(db, id);
    assertTransition(BATCH, 'batch', batch.quality_status, 'held');
    await db.query(`UPDATE batches SET quality_status = 'held', hold_reason = $2 WHERE id = $1`, [id, reason]);
    await recordAudit(db, ctx, { action: 'batch.hold', entityType: 'batch', entityId: id, after: { reason } });
    return { id, qualityStatus: 'held', holdReason: reason };
  });
}
export async function releaseBatch(ctx: Ctx, id: string) {
  return withTransaction(async (db) => {
    const batch = await lockBatch(db, id);
    assertTransition(BATCH, 'batch', batch.quality_status, 'released');
    if (batch.quality_status !== 'held') throw conflict('USE_INSPECTION', 'A batch in quarantine is released by passing its inspection.');
    await db.query(`UPDATE batches SET quality_status = 'released', hold_reason = NULL WHERE id = $1`, [id]);
    await recordAudit(db, ctx, { action: 'batch.release', entityType: 'batch', entityId: id });
    return { id, qualityStatus: 'released' };
  });
}
export async function rejectBatch(ctx: Ctx, id: string, reason: string) {
  return withTransaction(async (db) => {
    const batch = await lockBatch(db, id);
    assertTransition(BATCH, 'batch', batch.quality_status, 'rejected');
    await db.query(`UPDATE batches SET quality_status = 'rejected', hold_reason = $2 WHERE id = $1`, [id, reason]);
    await db.query(`UPDATE inspections SET status = 'failed', decided_at = now(), inspector_id = $2, notes = $3 WHERE batch_id = $1 AND status = 'pending'`, [id, ctx.actorId, reason]);
    await recordAudit(db, ctx, { action: 'batch.reject', entityType: 'batch', entityId: id, after: { reason } });
    return { id, qualityStatus: 'rejected' };
  });
}
/** Two-way traceability: where did this batch come from, and where did it go? */
export async function traceBatch(id: string) {
  const batch = (await pool.query(`SELECT b.id, b.batch_no, b.source, b.quality_status, b.created_at, i.sku, i.name, s.code AS supplier_code, s.name AS supplier_name, b.work_order_id
      FROM batches b JOIN items i ON i.id = b.item_id LEFT JOIN suppliers s ON s.id = b.supplier_id WHERE b.id = $1`, [id])).rows[0];
  if (!batch) throw notFound('Batch');
  const receipt = (await pool.query(`SELECT p.number AS po_number, r.delivery_note, r.created_at FROM goods_receipt_lines l JOIN goods_receipts r ON r.id = l.receipt_id JOIN purchase_orders p ON p.id = r.po_id WHERE l.batch_id = $1`, [id])).rows[0] ?? null;
  const producedBy = batch.work_order_id
    ? (await pool.query(`SELECT w.number, w.status, (SELECT json_agg(json_build_object('sku', i.sku, 'batchNo', b.batch_no, 'batchId', b.id, 'qty', c.qty::float8, 'supplier', s.code) ORDER BY i.sku) FROM wo_consumptions c JOIN items i ON i.id = c.item_id JOIN batches b ON b.id = c.batch_id LEFT JOIN suppliers s ON s.id = b.supplier_id WHERE c.work_order_id = w.id) AS inputs FROM work_orders w WHERE w.id = $1`, [batch.work_order_id])).rows[0]
    : null;
  const usedIn = (await pool.query(`SELECT w.number, w.status, c.qty::float8 AS qty, ob.id AS output_batch_id, ob.batch_no AS output_batch_no, oi.sku AS output_sku,
        (SELECT json_agg(json_build_object('number', d.number, 'customer', d.customer, 'status', d.status, 'qty', a.qty::float8)) FROM dispatch_allocations a JOIN dispatches d ON d.id = a.dispatch_id WHERE a.batch_id = ob.id) AS dispatched
      FROM wo_consumptions c JOIN work_orders w ON w.id = c.work_order_id LEFT JOIN batches ob ON ob.id = w.output_batch_id LEFT JOIN items oi ON oi.id = w.item_id WHERE c.batch_id = $1 ORDER BY w.number`, [id])).rows;
  const dispatchedTo = (await pool.query(`SELECT d.number, d.customer, d.status, a.qty::float8 AS qty FROM dispatch_allocations a JOIN dispatches d ON d.id = a.dispatch_id WHERE a.batch_id = $1 ORDER BY d.number`, [id])).rows;
  return { batch, receivedOn: receipt, producedBy, usedIn, dispatchedTo };
}

// ---- dispatch ----------------------------------------------------------------------------------------------------------
async function lockDispatch(db: Db, scope: Scope, id: string) {
  const d = (await db.query('SELECT * FROM dispatches WHERE id = $1 FOR UPDATE', [id])).rows[0];
  if (!d) throw notFound('Dispatch');
  await assertWarehouse(db, scope, d.warehouse_id).catch(() => { throw notFound('Dispatch'); });
  return d;
}
export async function createDispatch(ctx: Ctx, scope: Scope, b: { customer: string; warehouseId: string; carrier?: string; lines: { itemId: string; qty: number }[] }) {
  return withTransaction(async (db) => {
    await assertWarehouse(db, scope, b.warehouseId);
    const ids = b.lines.map((l) => l.itemId);
    if (new Set(ids).size !== ids.length) throw unprocessable('DUPLICATE_LINE', 'An item can appear only once per dispatch.');
    const kinds = (await db.query('SELECT id, kind FROM items WHERE id = ANY($1::uuid[])', [ids])).rows;
    if (kinds.length !== ids.length) throw notFound('Item');
    if (kinds.some((k: any) => k.kind !== 'finished')) throw unprocessable('NOT_FINISHED', 'Only finished goods can be dispatched.');
    const number = await nextNumber(db, 'DSP');
    const d = (await db.query(`INSERT INTO dispatches (number, customer, warehouse_id, carrier, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *`, [number, b.customer, b.warehouseId, b.carrier ?? 'sandbox-express', ctx.actorId])).rows[0];
    for (const l of b.lines) await db.query('INSERT INTO dispatch_lines (dispatch_id, item_id, qty) VALUES ($1,$2,$3)', [d.id, l.itemId, l.qty]);
    await recordAudit(db, ctx, { action: 'dispatch.create', entityType: 'dispatch', entityId: d.id, after: { number } });
    return d;
  });
}
export async function markDispatchReady(ctx: Ctx, scope: Scope, id: string) {
  return withTransaction(async (db) => {
    const d = await lockDispatch(db, scope, id);
    assertTransition(DISPATCH, 'dispatch', d.status, 'ready');
    const lines = (await db.query('SELECT l.item_id, l.qty::float8 AS qty, i.sku FROM dispatch_lines l JOIN items i ON i.id = l.item_id WHERE l.dispatch_id = $1', [id])).rows;
    await lockItems(db, lines.map((l: any) => l.item_id));
    const short: any[] = [];
    for (const l of lines) {
      const avail = await availableStock(db, l.item_id, d.warehouse_id); // only RELEASED batches count: quarantined or held output is not dispatch-ready
      if (avail + EPS < l.qty) short.push({ sku: l.sku, requested: l.qty, available: Math.max(0, avail) });
    }
    if (short.length) throw conflict('NOT_DISPATCH_READY', 'Some lines have no released stock (quality release is required before dispatch).', { shortages: short });
    const { rows } = await db.query(`UPDATE dispatches SET status = 'ready' WHERE id = $1 RETURNING *`, [id]);
    await recordAudit(db, ctx, { action: 'dispatch.ready', entityType: 'dispatch', entityId: id });
    return rows[0];
  });
}
/** Ship: allocate released batches FIFO, post the ledger, then book the carrier (idempotent; a carrier outage leaves the booking pending, not the stock wrong). */
export async function shipDispatch(ctx: Ctx, scope: Scope, id: string) {
  const out = await withTransaction(async (db) => {
    const d = await lockDispatch(db, scope, id);
    if (d.status === 'shipped') return { dispatch: d, replayed: true };
    assertTransition(DISPATCH, 'dispatch', d.status, 'shipped');
    const lines = (await db.query('SELECT item_id, qty::float8 AS qty FROM dispatch_lines WHERE dispatch_id = $1 ORDER BY item_id', [id])).rows;
    await lockItems(db, lines.map((l: any) => l.item_id));
    for (const l of lines) {
      let used;
      try {
        used = await allocateFifo(db, { itemId: l.item_id, warehouseId: d.warehouse_id, qty: l.qty, kind: 'dispatch', refType: 'dispatch', refId: id, userId: ctx.actorId });
      } catch (e) {
        if ((e as AppError).code === 'INSUFFICIENT_STOCK') throw conflict('NOT_DISPATCH_READY', 'Not enough released stock to ship this dispatch. Nothing was shipped.');
        throw e;
      }
      for (const u of used) await db.query('INSERT INTO dispatch_allocations (dispatch_id, item_id, batch_id, qty) VALUES ($1,$2,$3,$4)', [id, l.item_id, u.batchId, u.qty]);
    }
    const { rows } = await db.query(`UPDATE dispatches SET status = 'shipped', shipped_at = now(), shipment_status = 'pending' WHERE id = $1 AND status = 'ready' RETURNING *`, [id]);
    await emit(db, 'book_shipment', { dispatchId: id });
    await recordAudit(db, ctx, { action: 'dispatch.ship', entityType: 'dispatch', entityId: id });
    return { dispatch: rows[0], replayed: false };
  });
  if (!out.replayed) await bookShipment(id).catch(() => undefined); // best effort; the outbox event and the retry job finish it
  return { ...(await pool.query('SELECT * FROM dispatches WHERE id = $1', [id])).rows[0], replayed: out.replayed };
}
export async function cancelDispatch(ctx: Ctx, scope: Scope, id: string) {
  return withTransaction(async (db) => {
    const d = await lockDispatch(db, scope, id);
    assertTransition(DISPATCH, 'dispatch', d.status, 'cancelled');
    const { rows } = await db.query(`UPDATE dispatches SET status = 'cancelled' WHERE id = $1 RETURNING *`, [id]);
    await recordAudit(db, ctx, { action: 'dispatch.cancel', entityType: 'dispatch', entityId: id });
    return rows[0];
  });
}
export async function dispatchDetail(scope: Scope, id: string) {
  const d = (await pool.query('SELECT * FROM dispatches WHERE id = $1', [id])).rows[0];
  if (!d) throw notFound('Dispatch');
  await assertWarehouse(pool, scope, d.warehouse_id).catch(() => { throw notFound('Dispatch'); });
  const lines = (await pool.query('SELECT i.sku, l.qty::float8 AS qty FROM dispatch_lines l JOIN items i ON i.id = l.item_id WHERE l.dispatch_id = $1 ORDER BY i.sku', [id])).rows;
  const allocations = (await pool.query('SELECT i.sku, b.batch_no, a.qty::float8 AS qty FROM dispatch_allocations a JOIN items i ON i.id = a.item_id JOIN batches b ON b.id = a.batch_id WHERE a.dispatch_id = $1 ORDER BY i.sku, b.batch_no', [id])).rows;
  return { ...d, lines, allocations };
}

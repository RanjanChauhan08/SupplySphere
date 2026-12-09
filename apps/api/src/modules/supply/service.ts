/* eslint-disable @typescript-eslint/no-explicit-any -- rows from pg; inputs are validated with zod at the boundary */
/**
 * SupplySphere core: suppliers, items, purchasing, goods receipt, the stock ledger and adjustments.
 * Production, quality and dispatch live in production.ts; planning, analytics and CSV in reporting.ts.
 *
 * Integrity rules used throughout (see docs/ARCHITECTURE.md and docs/INCIDENTS.md):
 *  - stock only changes through postStock(): one ledger row (append-only) + one balance update in the SAME transaction; the CHECK on
 *    stock_balances makes negative stock impossible even if a code path is wrong;
 *  - every state change locks its row (SELECT ... FOR UPDATE), re-checks the state under the lock, and uses the state machines;
 *  - competing work orders are serialised by locking the item rows (always in id order, so two orders can never deadlock);
 *  - a goods receipt is unique per (purchase order, delivery note): a repeated delivery note can never post stock twice;
 *  - no network call happens inside a transaction; supplier/shipping calls are idempotent by key and retried from the outbox.
 */
import { env } from '../../config/env.js';
import { pool, type Db } from '../../db/pool.js';
import { withTransaction } from '../../db/tx.js';
import { recordAudit, type AuditContext } from '../../lib/audit.js';
import { providers } from '../../lib/engine.js';
import { AppError, conflict, forbidden, notFound, unprocessable } from '../../lib/errors.js';
import { receiptOutcomes, stockMovements } from '../../lib/metrics.js';
import { emit } from '../../lib/outbox.js';
import type { Scope } from '../../lib/scope.js';
import { assertTransition, PO } from '../../lib/state.js';

export type Ctx = AuditContext;
export const EPS = 1e-6;
export const r4 = (x: number) => Math.round((x + Number.EPSILON) * 1e4) / 1e4;
export const up4 = (x: number) => Math.ceil(x * 1e4 - 1e-6) / 1e4;
export const r2 = (x: number) => Math.round((x + Number.EPSILON) * 100) / 100;
const isUnique = (e: any, name?: string) => e?.code === '23505' && (!name || e.constraint === name);

// ---- units ------------------------------------------------------------------------------------------------------------
export type UnitMap = Map<string, { dimension: string; factor: number }>;
export async function loadUnits(db: Db): Promise<UnitMap> {
  const { rows } = await db.query('SELECT code, dimension, factor::float8 AS factor FROM units');
  return new Map(rows.map((r: any) => [r.code, { dimension: r.dimension, factor: r.factor }]));
}
/** Converts between two units of the same dimension. Mass cannot become volume or count: that is a 422, never a guess. */
export function convert(units: UnitMap, qty: number, from: string, to: string): number {
  const a = units.get(from), b = units.get(to);
  if (!a || !b) throw unprocessable('UNKNOWN_UNIT', `Unknown unit "${!a ? from : to}".`);
  if (a.dimension !== b.dimension) throw unprocessable('UNIT_MISMATCH', `Cannot convert ${from} (${a.dimension}) to ${to} (${b.dimension}).`);
  return r4((qty * a.factor) / b.factor);
}

// ---- scope --------------------------------------------------------------------------------------------------------------
/** Warehouse operators only see and work in their assigned warehouses; other roles are plant-wide. null = all. */
export async function allowedWarehouses(db: Db, scope: Scope): Promise<string[] | null> {
  if (scope.role !== 'warehouse_operator') return null;
  return (await db.query('SELECT warehouse_id FROM user_warehouses WHERE user_id = $1', [scope.userId])).rows.map((r: any) => r.warehouse_id);
}
export async function assertWarehouse(db: Db, scope: Scope, warehouseId: string) {
  const ids = await allowedWarehouses(db, scope);
  if (ids && !ids.includes(warehouseId)) throw notFound('Warehouse'); // foreign warehouse: 404, so identifiers cannot be probed
  const ok = (await db.query('SELECT 1 FROM warehouses WHERE id = $1 AND active', [warehouseId])).rowCount;
  if (!ok) throw notFound('Warehouse');
}
export async function supplierIdOf(db: Db, scope: Scope): Promise<string | null> {
  if (scope.role !== 'supplier') return null;
  const r = (await db.query('SELECT id FROM suppliers WHERE user_id = $1', [scope.userId])).rows[0];
  if (!r) throw forbidden('This account is not linked to a supplier.');
  return r.id;
}
export const nextNumber = async (db: Db, prefix: string) => `${prefix}-${(await db.query("SELECT nextval('document_seq') AS n")).rows[0].n}`;

// ---- stock core ---------------------------------------------------------------------------------------------------------
export interface Posting { itemId: string; warehouseId: string; batchId: string; delta: number; kind: 'receipt' | 'issue' | 'output' | 'adjustment' | 'dispatch' | 'opening'; refType?: string; refId?: string; note?: string; userId?: string | null }
export async function postStock(db: Db, p: Posting) {
  const delta = r4(p.delta);
  if (delta === 0) return;
  try {
    if (delta > 0) {
      await db.query(
        `INSERT INTO stock_balances (item_id, warehouse_id, batch_id, qty) VALUES ($1,$2,$3,$4)
         ON CONFLICT (item_id, warehouse_id, batch_id) DO UPDATE SET qty = stock_balances.qty + EXCLUDED.qty`,
        [p.itemId, p.warehouseId, p.batchId, delta],
      );
    } else {
      // A decrease must be an UPDATE: an upsert would test the proposed negative row against the CHECK before looking for the existing one.
      const r = await db.query(`UPDATE stock_balances SET qty = qty + $4 WHERE item_id = $1 AND warehouse_id = $2 AND batch_id = $3`, [p.itemId, p.warehouseId, p.batchId, delta]);
      if (r.rowCount === 0) throw conflict('INSUFFICIENT_STOCK', 'Not enough stock in this batch for that movement.');
    }
  } catch (e: any) {
    if (e?.code === '23514') throw conflict('INSUFFICIENT_STOCK', 'Not enough stock in this batch for that movement.');
    throw e;
  }
  await db.query(
    `INSERT INTO stock_ledger (item_id, warehouse_id, batch_id, qty_delta, kind, ref_type, ref_id, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [p.itemId, p.warehouseId, p.batchId, delta, p.kind, p.refType ?? null, p.refId ?? null, p.note ?? null, p.userId ?? null],
  );
  stockMovements.inc({ kind: p.kind });
}
/** Released on-hand minus active reservations, for one item in one warehouse. Call it under the item row lock. */
export async function availableStock(db: Db, itemId: string, warehouseId: string): Promise<number> {
  const { rows } = await db.query(
    `SELECT COALESCE((SELECT sum(sb.qty) FROM stock_balances sb JOIN batches b ON b.id = sb.batch_id WHERE sb.item_id = $1 AND sb.warehouse_id = $2 AND b.quality_status = 'released'), 0)
          - COALESCE((SELECT sum(qty) FROM material_reservations WHERE item_id = $1 AND warehouse_id = $2 AND status = 'active'), 0) AS avail`,
    [itemId, warehouseId],
  );
  return r4(Number(rows[0].avail));
}
export const lockItems = (db: Db, ids: string[]) => db.query('SELECT id FROM items WHERE id = ANY($1::uuid[]) ORDER BY id FOR UPDATE', [[...new Set(ids)]]);
/** Takes `qty` from released batches, oldest first (FIFO), posting each movement. Returns the batches used. */
export async function allocateFifo(db: Db, o: { itemId: string; warehouseId: string; qty: number; kind: 'issue' | 'dispatch'; refType: string; refId: string; userId: string | null }) {
  const { rows } = await db.query(
    `SELECT sb.batch_id, sb.qty::float8 AS qty FROM stock_balances sb JOIN batches b ON b.id = sb.batch_id
      WHERE sb.item_id = $1 AND sb.warehouse_id = $2 AND b.quality_status = 'released' AND sb.qty > 0
      ORDER BY b.created_at, b.id FOR UPDATE OF sb`,
    [o.itemId, o.warehouseId],
  );
  let need = r4(o.qty);
  const used: { batchId: string; qty: number }[] = [];
  for (const r of rows) {
    if (need <= EPS) break;
    const take = r4(Math.min(need, r.qty));
    await postStock(db, { itemId: o.itemId, warehouseId: o.warehouseId, batchId: r.batch_id, delta: -take, kind: o.kind, refType: o.refType, refId: o.refId, userId: o.userId });
    used.push({ batchId: r.batch_id, qty: take });
    need = r4(need - take);
  }
  if (need > EPS) throw conflict('INSUFFICIENT_STOCK', 'Not enough released stock (stock on hold or in quarantine cannot be used).', { missing: need });
  return used;
}

// ---- suppliers ----------------------------------------------------------------------------------------------------------
export async function createSupplier(ctx: Ctx, b: { code: string; name: string; email?: string }) {
  try {
    const { rows } = await pool.query(`INSERT INTO suppliers (code, name, email) VALUES ($1,$2,$3) RETURNING *`, [b.code, b.name, b.email ?? null]);
    await recordAudit(pool, ctx, { action: 'supplier.create', entityType: 'supplier', entityId: rows[0].id, after: rows[0] });
    return rows[0];
  } catch (e) {
    if (isUnique(e)) throw conflict('DUPLICATE_SUPPLIER', 'A supplier with this code already exists.');
    throw e;
  }
}
export async function setSupplierStatus(ctx: Ctx, id: string, status: 'active' | 'suspended') {
  const { rows } = await pool.query(`UPDATE suppliers SET status = $2 WHERE id = $1 RETURNING *`, [id, status]);
  if (!rows[0]) throw notFound('Supplier');
  await recordAudit(pool, ctx, { action: `supplier.${status}`, entityType: 'supplier', entityId: id, after: { status } });
  return rows[0];
}

// ---- items --------------------------------------------------------------------------------------------------------------
export interface ItemInput { sku: string; name: string; kind: 'raw' | 'finished'; baseUnit: string; unitCost?: number; reorderPoint?: number; leadTimeDays?: number; inspectOnReceipt?: boolean }
export async function createItem(ctx: Ctx, b: ItemInput, db: Db = pool) {
  try {
    const { rows } = await db.query(
      `INSERT INTO items (sku, name, kind, base_unit, unit_cost, reorder_point, lead_time_days, inspect_on_receipt) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [b.sku, b.name, b.kind, b.baseUnit, b.unitCost ?? 0, b.reorderPoint ?? 0, b.leadTimeDays ?? 0, b.inspectOnReceipt ?? false],
    );
    await recordAudit(db, ctx, { action: 'item.create', entityType: 'item', entityId: rows[0].id, after: { sku: b.sku } });
    return rows[0];
  } catch (e: any) {
    if (isUnique(e)) throw conflict('DUPLICATE_SKU', `SKU ${b.sku} already exists.`);
    if (e?.code === '23503') throw unprocessable('UNKNOWN_UNIT', `Unknown unit "${b.baseUnit}".`);
    throw e;
  }
}
export async function updateItem(ctx: Ctx, id: string, b: Partial<{ name: string; unitCost: number; reorderPoint: number; leadTimeDays: number; inspectOnReceipt: boolean; active: boolean }>) {
  const { rows } = await pool.query(
    `UPDATE items SET name = COALESCE($2, name), unit_cost = COALESCE($3, unit_cost), reorder_point = COALESCE($4, reorder_point),
       lead_time_days = COALESCE($5, lead_time_days), inspect_on_receipt = COALESCE($6, inspect_on_receipt), active = COALESCE($7, active) WHERE id = $1 RETURNING *`,
    [id, b.name ?? null, b.unitCost ?? null, b.reorderPoint ?? null, b.leadTimeDays ?? null, b.inspectOnReceipt ?? null, b.active ?? null],
  );
  if (!rows[0]) throw notFound('Item');
  await recordAudit(pool, ctx, { action: 'item.update', entityType: 'item', entityId: id, after: b });
  return rows[0];
}
export async function itemDetail(scope: Scope, id: string) {
  const item = (await pool.query(`SELECT id, sku, name, kind, base_unit, unit_cost::float8, reorder_point::float8, lead_time_days, inspect_on_receipt, active FROM items WHERE id = $1`, [id])).rows[0];
  if (!item) throw notFound('Item');
  const allowed = await allowedWarehouses(pool, scope);
  const batches = (await pool.query(
    `SELECT b.id AS batch_id, b.batch_no, b.quality_status, w.id AS warehouse_id, w.code AS warehouse, sb.qty::float8 AS qty, b.created_at
       FROM stock_balances sb JOIN batches b ON b.id = sb.batch_id JOIN warehouses w ON w.id = sb.warehouse_id
      WHERE sb.item_id = $1 AND sb.qty > 0 AND ($2::uuid[] IS NULL OR sb.warehouse_id = ANY($2)) ORDER BY b.created_at, b.id`,
    [id, allowed],
  )).rows;
  return { ...item, batches };
}

// ---- purchasing ---------------------------------------------------------------------------------------------------------
export interface PoInput { supplierId: string; notes?: string; lines: { itemId: string; qty: number; unit: string; unitPrice: number; expectedDate?: string }[] }
export async function createPurchaseOrder(ctx: Ctx, b: PoInput) {
  return withTransaction(async (db) => {
    const sup = (await db.query('SELECT id, status FROM suppliers WHERE id = $1', [b.supplierId])).rows[0];
    if (!sup) throw notFound('Supplier');
    if (sup.status !== 'active') throw conflict('SUPPLIER_SUSPENDED', 'This supplier is suspended; no new orders can be raised.');
    const units = await loadUnits(db);
    const itemIds = b.lines.map((l) => l.itemId);
    if (new Set(itemIds).size !== itemIds.length) throw unprocessable('DUPLICATE_LINE', 'Each item can appear only once on an order.');
    const items = new Map((await db.query('SELECT id, base_unit, kind, active FROM items WHERE id = ANY($1::uuid[])', [itemIds])).rows.map((r: any) => [r.id, r]));
    let total = 0;
    const prepared = b.lines.map((l, i) => {
      const it = items.get(l.itemId);
      if (!it || !it.active) throw notFound('Item');
      if (it.kind !== 'raw') throw unprocessable('NOT_PURCHASABLE', 'Only raw materials can be purchased.');
      total += l.qty * l.unitPrice;
      return { ...l, lineNo: i + 1, qtyBase: convert(units, l.qty, l.unit, it.base_unit) };
    });
    const number = await nextNumber(db, 'PO');
    const po = (await db.query(`INSERT INTO purchase_orders (number, supplier_id, total, created_by, notes) VALUES ($1,$2,$3,$4,$5) RETURNING *`, [number, b.supplierId, r2(total), ctx.actorId, b.notes ?? null])).rows[0];
    for (const l of prepared)
      await db.query(`INSERT INTO po_lines (po_id, line_no, item_id, qty, unit, qty_base, unit_price, expected_date) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [po.id, l.lineNo, l.itemId, l.qty, l.unit, l.qtyBase, l.unitPrice, l.expectedDate ?? null]);
    await recordAudit(db, ctx, { action: 'po.create', entityType: 'purchase_order', entityId: po.id, after: { number, total: po.total } });
    return po;
  });
}
async function lockPo(db: Db, id: string) {
  const po = (await db.query('SELECT * FROM purchase_orders WHERE id = $1 FOR UPDATE', [id])).rows[0];
  if (!po) throw notFound('Purchase order');
  return po;
}
async function poStep(ctx: Ctx, id: string, to: string, extra: (db: Db, po: any) => Promise<void> = async () => undefined) {
  return withTransaction(async (db) => {
    const po = await lockPo(db, id);
    assertTransition(PO, 'purchase order', po.status, to);
    await extra(db, po);
    const { rows } = await db.query(
      `UPDATE purchase_orders SET status = $2, approved_by = CASE WHEN $2 = 'approved' THEN $3::uuid ELSE approved_by END, approved_at = CASE WHEN $2 = 'approved' THEN now() ELSE approved_at END WHERE id = $1 AND status = $4 RETURNING *`,
      [id, to, ctx.actorId, po.status],
    );
    await recordAudit(db, ctx, { action: `po.${to}`, entityType: 'purchase_order', entityId: id, before: { status: po.status }, after: { status: to } });
    return rows[0];
  });
}
export const submitPo = (ctx: Ctx, id: string) => poStep(ctx, id, 'submitted');
export const cancelPo = (ctx: Ctx, id: string) => poStep(ctx, id, 'cancelled');
export const closePo = (ctx: Ctx, id: string) => poStep(ctx, id, 'received', async (db, po) => {
  if (po.status !== 'partially_received') throw conflict('INVALID_TRANSITION', 'Only a partially received order can be closed short.');
  void db;
});
export async function approvePo(ctx: Ctx, scope: Scope, id: string) {
  const po = await poStep(ctx, id, 'approved', async (_db, p) => {
    // Approval limits: procurement officers approve up to the limit; anything above needs a finance officer.
    if (Number(p.total) > env.PO_APPROVAL_LIMIT && scope.role !== 'finance_officer')
      throw new AppError(403, 'APPROVAL_LIMIT_EXCEEDED', `Orders above ₹${env.PO_APPROVAL_LIMIT.toLocaleString('en-IN')} need approval by a finance officer.`);
  });
  await withTransaction((db) => emit(db, 'notify_supplier', { poId: id }));
  await notifySupplier(id).catch(() => undefined); // best effort now; the outbox event retries until it works
  return po;
}
/** Sends the approved order to the supplier API once (idempotent by key; a repeat finds supplier_ref already set). */
export async function notifySupplier(poId: string) {
  const po = (await pool.query(`SELECT p.id, p.number, p.status, p.supplier_ref, s.code AS supplier_code FROM purchase_orders p JOIN suppliers s ON s.id = p.supplier_id WHERE p.id = $1`, [poId])).rows[0];
  if (!po || po.supplier_ref || po.status === 'cancelled') return { skipped: true };
  const lines = (await pool.query(`SELECT i.sku, l.qty_base::float8 AS qty FROM po_lines l JOIN items i ON i.id = l.item_id WHERE l.po_id = $1 ORDER BY l.line_no`, [poId])).rows;
  const res = await providers.supplierOrder({ idempotencyKey: `po-${po.id}`, supplierCode: po.supplier_code, poNumber: po.number, lines });
  await pool.query('UPDATE purchase_orders SET supplier_ref = $2 WHERE id = $1 AND supplier_ref IS NULL', [poId, res.supplierRef]);
  return { supplierRef: res.supplierRef };
}
export async function acknowledgePo(ctx: Ctx, scope: Scope, id: string) {
  return withTransaction(async (db) => {
    const supplierId = await supplierIdOf(db, scope);
    const po = (await db.query('SELECT * FROM purchase_orders WHERE id = $1 AND supplier_id = $2 FOR UPDATE', [id, supplierId])).rows[0];
    if (!po) throw notFound('Purchase order');
    if (po.status !== 'approved' && po.status !== 'partially_received') throw conflict('INVALID_TRANSITION', 'Only an approved order can be acknowledged.');
    if (!po.supplier_ack_at) {
      await db.query('UPDATE purchase_orders SET supplier_ack_at = now() WHERE id = $1', [id]);
      await recordAudit(db, ctx, { action: 'po.acknowledge', entityType: 'purchase_order', entityId: id });
    }
    return (await db.query('SELECT * FROM purchase_orders WHERE id = $1', [id])).rows[0];
  });
}
export async function purchaseOrderDetail(scope: Scope, id: string) {
  const supplierId = await supplierIdOf(pool, scope);
  const po = (await pool.query(`SELECT p.*, p.total::float8 AS total, s.name AS supplier_name, s.code AS supplier_code FROM purchase_orders p JOIN suppliers s ON s.id = p.supplier_id WHERE p.id = $1 AND ($2::uuid IS NULL OR p.supplier_id = $2)`, [id, supplierId])).rows[0];
  if (!po) throw notFound('Purchase order');
  const lines = (await pool.query(
    `SELECT l.id, l.line_no, i.sku, i.name, l.qty::float8, l.unit, l.qty_base::float8, i.base_unit, l.unit_price::float8, l.received_base::float8, l.expected_date FROM po_lines l JOIN items i ON i.id = l.item_id WHERE l.po_id = $1 ORDER BY l.line_no`, [id])).rows;
  const receipts = (await pool.query(`SELECT r.id, r.delivery_note, r.created_at, w.code AS warehouse FROM goods_receipts r JOIN warehouses w ON w.id = r.warehouse_id WHERE r.po_id = $1 ORDER BY r.created_at`, [id])).rows;
  return { ...po, lines, receipts };
}

// ---- goods receipt ----------------------------------------------------------------------------------------------------
export interface ReceiptInput { poId: string; deliveryNote: string; warehouseId: string; lines: { poLineId: string; qty: number; unit: string; batchNo?: string }[] }
export async function createReceipt(ctx: Ctx, scope: Scope, b: ReceiptInput) {
  try {
    return await withTransaction(async (db) => {
      await assertWarehouse(db, scope, b.warehouseId);
      const po = await lockPo(db, b.poId); // serialises concurrent receipts of the same order
      if (po.status !== 'approved' && po.status !== 'partially_received') throw conflict('PO_NOT_RECEIVABLE', 'Only an approved order can receive goods.');
      const sup = (await db.query('SELECT code FROM suppliers WHERE id = $1', [po.supplier_id])).rows[0];
      const ids = b.lines.map((l) => l.poLineId);
      if (new Set(ids).size !== ids.length) throw unprocessable('DUPLICATE_LINE', 'A line can appear only once per receipt.');
      let receipt;
      try {
        receipt = (await db.query(`INSERT INTO goods_receipts (po_id, delivery_note, warehouse_id, received_by) VALUES ($1,$2,$3,$4) RETURNING *`, [b.poId, b.deliveryNote, b.warehouseId, ctx.actorId])).rows[0];
      } catch (e) {
        if (isUnique(e)) throw conflict('DUPLICATE_RECEIPT', `Delivery note ${b.deliveryNote} was already received on this order. Nothing was posted.`);
        throw e;
      }
      const units = await loadUnits(db);
      const posted: any[] = [];
      for (const l of b.lines) {
        const line = (await db.query(
          `SELECT l.*, i.base_unit, i.inspect_on_receipt, i.sku FROM po_lines l JOIN items i ON i.id = l.item_id WHERE l.id = $1 AND l.po_id = $2 FOR UPDATE OF l`, [l.poLineId, b.poId])).rows[0];
        if (!line) throw notFound('Order line');
        const qtyBase = convert(units, l.qty, l.unit, line.base_unit);
        const remaining = r4(Number(line.qty_base) - Number(line.received_base));
        const max = r4(Number(line.qty_base) * (1 + env.RECEIPT_TOLERANCE) - Number(line.received_base));
        if (qtyBase > max + EPS) throw unprocessable('OVER_RECEIPT', `Line ${line.line_no} (${line.sku}): receiving ${qtyBase} exceeds the allowed ${Math.max(0, max)} (outstanding ${Math.max(0, remaining)} plus ${env.RECEIPT_TOLERANCE * 100}% tolerance).`, { lineNo: line.line_no, max: Math.max(0, max) });
        const batchNo = l.batchNo ?? `${sup.code}-${po.number}-${line.line_no}-${receipt.id.slice(0, 4).toUpperCase()}`;
        const status = line.inspect_on_receipt ? 'quarantine' : 'released';
        let batch;
        try {
          batch = (await db.query(`INSERT INTO batches (item_id, batch_no, source, supplier_id, quality_status) VALUES ($1,$2,'receipt',$3,$4) RETURNING id, batch_no`, [line.item_id, batchNo, po.supplier_id, status])).rows[0];
        } catch (e) {
          if (isUnique(e)) throw conflict('BATCH_EXISTS', `Batch ${batchNo} already exists for ${line.sku}.`);
          throw e;
        }
        if (line.inspect_on_receipt) await db.query(`INSERT INTO inspections (batch_id, kind) VALUES ($1,'incoming')`, [batch.id]);
        await postStock(db, { itemId: line.item_id, warehouseId: b.warehouseId, batchId: batch.id, delta: qtyBase, kind: 'receipt', refType: 'goods_receipt', refId: receipt.id, userId: ctx.actorId });
        await db.query('UPDATE po_lines SET received_base = received_base + $2 WHERE id = $1', [line.id, qtyBase]);
        await db.query('INSERT INTO goods_receipt_lines (receipt_id, po_line_id, item_id, qty_base, batch_id) VALUES ($1,$2,$3,$4,$5)', [receipt.id, line.id, line.item_id, qtyBase, batch.id]);
        posted.push({ sku: line.sku, qtyBase, batchNo: batch.batch_no, batchId: batch.id, qualityStatus: status });
      }
      const open = (await db.query('SELECT count(*)::int AS n FROM po_lines WHERE po_id = $1 AND received_base < qty_base - 0.00005', [b.poId])).rows[0].n;
      const next = open === 0 ? 'received' : 'partially_received';
      if (next !== po.status) await db.query('UPDATE purchase_orders SET status = $2 WHERE id = $1', [b.poId, next]);
      await recordAudit(db, ctx, { action: 'receipt.create', entityType: 'goods_receipt', entityId: receipt.id, after: { poId: b.poId, deliveryNote: b.deliveryNote, lines: posted.length } });
      receiptOutcomes.inc({ outcome: 'posted' });
      return { ...receipt, poStatus: next, lines: posted };
    });
  } catch (e) {
    const code = (e as AppError).code;
    if (code === 'DUPLICATE_RECEIPT') receiptOutcomes.inc({ outcome: 'duplicate' });
    else if (e instanceof AppError) receiptOutcomes.inc({ outcome: 'rejected' });
    throw e;
  }
}

// ---- adjustments (approval limits) ------------------------------------------------------------------------------------
export async function requestAdjustment(ctx: Ctx, scope: Scope, b: { itemId: string; warehouseId: string; batchId: string; qtyDelta: number; reason: string }) {
  return withTransaction(async (db) => {
    await assertWarehouse(db, scope, b.warehouseId);
    await lockItems(db, [b.itemId]);
    const item = (await db.query('SELECT unit_cost::float8 AS cost FROM items WHERE id = $1', [b.itemId])).rows[0];
    const batch = (await db.query('SELECT id FROM batches WHERE id = $1 AND item_id = $2', [b.batchId, b.itemId])).rows[0];
    if (!item || !batch) throw notFound('Item or batch');
    const value = r2(Math.abs(b.qtyDelta) * item.cost);
    const auto = value <= env.ADJUSTMENT_AUTO_LIMIT;
    const adj = (await db.query(
      `INSERT INTO stock_adjustments (item_id, warehouse_id, batch_id, qty_delta, value, reason, status, requested_by, decided_by, decided_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,NULL,CASE WHEN $7 = 'approved' THEN now() END) RETURNING *`,
      [b.itemId, b.warehouseId, b.batchId, b.qtyDelta, value, b.reason, auto ? 'approved' : 'pending', ctx.actorId])).rows[0];
    if (auto) await postStock(db, { itemId: b.itemId, warehouseId: b.warehouseId, batchId: b.batchId, delta: b.qtyDelta, kind: 'adjustment', refType: 'stock_adjustment', refId: adj.id, note: b.reason, userId: ctx.actorId });
    await recordAudit(db, ctx, { action: auto ? 'adjustment.auto_approved' : 'adjustment.requested', entityType: 'stock_adjustment', entityId: adj.id, after: { qtyDelta: b.qtyDelta, value, reason: b.reason } });
    return adj;
  });
}
export async function decideAdjustment(ctx: Ctx, id: string, approve: boolean) {
  return withTransaction(async (db) => {
    const adj = (await db.query('SELECT * FROM stock_adjustments WHERE id = $1 FOR UPDATE', [id])).rows[0];
    if (!adj) throw notFound('Adjustment');
    if (adj.status !== 'pending') throw conflict('ALREADY_DECIDED', 'This adjustment has already been decided.');
    if (adj.requested_by === ctx.actorId) throw new AppError(403, 'SELF_APPROVAL', 'You cannot approve your own adjustment.');
    await lockItems(db, [adj.item_id]);
    if (approve) await postStock(db, { itemId: adj.item_id, warehouseId: adj.warehouse_id, batchId: adj.batch_id, delta: Number(adj.qty_delta), kind: 'adjustment', refType: 'stock_adjustment', refId: id, note: adj.reason, userId: ctx.actorId });
    const { rows } = await db.query(`UPDATE stock_adjustments SET status = $2, decided_by = $3, decided_at = now() WHERE id = $1 RETURNING *`, [id, approve ? 'approved' : 'rejected', ctx.actorId]);
    await recordAudit(db, ctx, { action: approve ? 'adjustment.approved' : 'adjustment.rejected', entityType: 'stock_adjustment', entityId: id, after: { qtyDelta: adj.qty_delta } });
    return rows[0];
  });
}

/** Incident tool: any balance that no longer equals the sum of its ledger rows. Should always be empty. */
export async function reconcileStock() {
  const { rows } = await pool.query(
    `SELECT sb.item_id, i.sku, sb.warehouse_id, sb.batch_id, sb.qty::float8 AS balance, COALESCE(l.total, 0)::float8 AS ledger
       FROM stock_balances sb JOIN items i ON i.id = sb.item_id
       LEFT JOIN (SELECT item_id, warehouse_id, batch_id, sum(qty_delta) AS total FROM stock_ledger GROUP BY 1,2,3) l USING (item_id, warehouse_id, batch_id)
      WHERE sb.qty <> COALESCE(l.total, 0)`,
  );
  return { consistent: rows.length === 0, mismatches: rows };
}

// ---- jobs ---------------------------------------------------------------------------------------------------------------
export async function bookShipment(dispatchId: string) {
  const d = (await pool.query(`SELECT id, number, carrier, shipment_status FROM dispatches WHERE id = $1`, [dispatchId])).rows[0];
  if (!d || d.shipment_status !== 'pending') return { skipped: true };
  const parcels = Math.max(1, (await pool.query('SELECT count(*)::int AS n FROM dispatch_allocations WHERE dispatch_id = $1', [dispatchId])).rows[0].n);
  const res = await providers.shipment({ idempotencyKey: `dsp-${d.id}`, carrier: d.carrier, reference: d.number, parcels });
  await pool.query(`UPDATE dispatches SET tracking_no = $2, shipment_status = 'booked' WHERE id = $1 AND shipment_status = 'pending'`, [dispatchId, res.trackingNo]);
  return { trackingNo: res.trackingNo };
}
export async function retryShipments() {
  const { rows } = await pool.query(`SELECT id FROM dispatches WHERE shipment_status = 'pending' AND shipped_at < now() - interval '30 seconds' LIMIT 50`);
  let booked = 0;
  for (const r of rows) if ((await bookShipment(r.id).catch(() => null))?.trackingNo) booked++;
  return { pending: rows.length, booked };
}
export async function releaseOrphanReservations() {
  const { rowCount } = await pool.query(`UPDATE material_reservations SET status = 'released' WHERE status = 'active' AND work_order_id IN (SELECT id FROM work_orders WHERE status IN ('cancelled','completed'))`);
  return { released: rowCount };
}
export async function lowStockScan() {
  const { rows } = await pool.query(
    `SELECT i.id, i.sku, i.reorder_point::float8 AS rp, COALESCE(s.q, 0)::float8 AS onhand
       FROM items i LEFT JOIN (SELECT sb.item_id, sum(sb.qty) q FROM stock_balances sb JOIN batches b ON b.id = sb.batch_id WHERE b.quality_status = 'released' GROUP BY 1) s ON s.item_id = i.id
      WHERE i.active AND i.reorder_point > 0 AND COALESCE(s.q, 0) < i.reorder_point`,
  );
  const officers = (await pool.query(`SELECT id FROM users WHERE role = 'procurement_officer' AND disabled_at IS NULL`)).rows;
  const { queueNotification } = await import('../../lib/notify.js');
  const day = new Date().toISOString().slice(0, 10);
  let queued = 0;
  for (const it of rows) for (const o of officers) {
    const id = await withTransaction((db) => queueNotification(db, { userId: o.id, template: 'low_stock', subject: `Low stock: ${it.sku}`, body: `${it.sku} is at ${it.onhand} (reorder point ${it.rp}).`, dedupeKey: `low-stock:${it.id}:${o.id}:${day}` }));
    if (id) queued++;
  }
  return { lowItems: rows.length, queued };
}

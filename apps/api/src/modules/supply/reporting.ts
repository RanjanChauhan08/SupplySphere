/* eslint-disable @typescript-eslint/no-explicit-any -- rows from pg; inputs are validated with zod at the boundary */
/** Stock views, MRP planning and analytics (calls the Python services), barcode/QR scan, CSV import/export, downtime. */
import { z } from 'zod';
import { pool } from '../../db/pool.js';
import { withTransaction } from '../../db/tx.js';
import { recordAudit } from '../../lib/audit.js';
import { mrp, ops } from '../../lib/engine.js';
import { notFound, unprocessable } from '../../lib/errors.js';
import type { Scope } from '../../lib/scope.js';
import { allowedWarehouses, assertWarehouse, convert, createItem, loadUnits, type Ctx } from './service.js';

// ---- stock views -------------------------------------------------------------------------------------------------------
export async function stockSummary(scope: Scope, q: { warehouseId?: string; search?: string }) {
  const allowed = await allowedWarehouses(pool, scope);
  const { rows } = await pool.query(
    `SELECT i.id AS item_id, i.sku, i.name, i.kind, i.base_unit, i.reorder_point::float8 AS reorder_point, w.id AS warehouse_id, w.code AS warehouse,
            COALESCE(sum(sb.qty), 0)::float8 AS on_hand,
            COALESCE(sum(sb.qty) FILTER (WHERE b.quality_status = 'released'), 0)::float8 AS released,
            COALESCE((SELECT sum(r.qty) FROM material_reservations r WHERE r.item_id = i.id AND r.warehouse_id = w.id AND r.status = 'active'), 0)::float8 AS reserved
       FROM stock_balances sb JOIN items i ON i.id = sb.item_id JOIN warehouses w ON w.id = sb.warehouse_id JOIN batches b ON b.id = sb.batch_id
      WHERE sb.qty > 0 AND ($1::uuid[] IS NULL OR sb.warehouse_id = ANY($1)) AND ($2::uuid IS NULL OR sb.warehouse_id = $2) AND ($3::text IS NULL OR i.sku ILIKE $3 OR i.name ILIKE $3)
      GROUP BY i.id, w.id ORDER BY i.sku, w.code LIMIT 500`,
    [allowed, q.warehouseId ?? null, q.search ? `%${q.search.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null],
  );
  return rows.map((r: any) => ({ ...r, available: Math.round((r.released - r.reserved) * 1e4) / 1e4 }));
}
export async function stockLedger(scope: Scope, q: { itemId?: string; warehouseId?: string; limit: number; beforeId?: number }) {
  const allowed = await allowedWarehouses(pool, scope);
  const { rows } = await pool.query(
    `SELECT l.id::text AS id, i.sku, w.code AS warehouse, b.batch_no, l.qty_delta::float8 AS qty_delta, l.kind, l.ref_type, l.ref_id, l.note, l.created_at
       FROM stock_ledger l JOIN items i ON i.id = l.item_id JOIN warehouses w ON w.id = l.warehouse_id JOIN batches b ON b.id = l.batch_id
      WHERE ($1::uuid IS NULL OR l.item_id = $1) AND ($2::uuid IS NULL OR l.warehouse_id = $2) AND ($3::uuid[] IS NULL OR l.warehouse_id = ANY($3)) AND ($4::bigint IS NULL OR l.id < $4)
      ORDER BY l.id DESC LIMIT $5`,
    [q.itemId ?? null, q.warehouseId ?? null, allowed, q.beforeId ?? null, q.limit + 1],
  );
  const more = rows.length > q.limit;
  const items = rows.slice(0, q.limit);
  return { items, nextBeforeId: more ? items[items.length - 1].id : null };
}

// ---- MRP + analytics ---------------------------------------------------------------------------------------------------
export async function runMrp(b: { horizonDays: number; capacityUnitsPerDay: number }) {
  const items = (await pool.query(
    `SELECT i.id AS "itemId", i.sku, i.kind, i.reorder_point::float8 AS "reorderPoint", i.lead_time_days AS "leadTimeDays",
        COALESCE((SELECT sum(sb.qty) FROM stock_balances sb JOIN batches bb ON bb.id = sb.batch_id WHERE sb.item_id = i.id AND bb.quality_status = 'released'), 0)::float8 AS "onHand",
        COALESCE((SELECT sum(r.qty) FROM material_reservations r WHERE r.item_id = i.id AND r.status = 'active'), 0)::float8 AS reserved,
        CASE WHEN i.kind = 'raw' THEN COALESCE((SELECT sum(l.qty_base - l.received_base) FROM po_lines l JOIN purchase_orders p ON p.id = l.po_id WHERE l.item_id = i.id AND p.status IN ('approved','partially_received') AND l.qty_base > l.received_base), 0)
             ELSE COALESCE((SELECT sum(w.qty) FROM work_orders w WHERE w.item_id = i.id AND w.status IN ('planned','released','in_progress')), 0) END::float8 AS inbound,
        COALESCE((SELECT sum(a.qty) FROM dispatch_allocations a JOIN dispatches d ON d.id = a.dispatch_id WHERE a.item_id = i.id AND d.status = 'shipped' AND d.shipped_at > now() - interval '30 days'), 0)::float8 AS "shippedLast30d"
       FROM items i WHERE i.active`)).rows;
  const u = await loadUnits(pool);
  const raw = (await pool.query(`SELECT b.item_id AS "itemId", b.output_qty::float8 AS "outputQty", l.component_id AS cid, l.qty::float8 AS qty, l.unit, l.scrap_pct::float8 AS "scrapPct", c.base_unit
      FROM boms b JOIN bom_lines l ON l.bom_id = b.id JOIN items c ON c.id = l.component_id WHERE b.status = 'active'`)).rows;
  const boms = new Map<string, any>();
  for (const r of raw) {
    const m = boms.get(r.itemId) ?? { itemId: r.itemId, outputQty: r.outputQty, lines: [] };
    m.lines.push({ componentId: r.cid, qty: convert(u, r.qty, r.unit, r.base_unit), scrapPct: r.scrapPct });
    boms.set(r.itemId, m);
  }
  return mrp.run({ horizonDays: b.horizonDays, capacityUnitsPerDay: b.capacityUnitsPerDay, items, boms: [...boms.values()] });
}
export async function analyticsOverview() {
  const q = async (sql: string) => (await pool.query(sql)).rows;
  const poLines = await q(`SELECT p.supplier_id AS "supplierId", s.name AS "supplierName", l.qty_base::float8 AS "orderedQty", l.received_base::float8 AS "receivedQty", to_char(l.expected_date, 'YYYY-MM-DD') AS "expectedDate",
      (SELECT min(r.created_at) FROM goods_receipt_lines g JOIN goods_receipts r ON r.id = g.receipt_id WHERE g.po_line_id = l.id) AS "firstReceivedAt",
      COALESCE((SELECT sum(g.qty_base) FROM goods_receipt_lines g JOIN batches b ON b.id = g.batch_id WHERE g.po_line_id = l.id AND b.quality_status = 'rejected'), 0)::float8 AS "rejectedQty"
    FROM po_lines l JOIN purchase_orders p ON p.id = l.po_id JOIN suppliers s ON s.id = p.supplier_id WHERE p.status <> 'cancelled' AND p.status <> 'draft'`);
  const stock = await q(`SELECT i.sku, sb.qty::float8 AS qty, b.created_at AS "receivedAt", i.unit_cost::float8 AS "unitCost" FROM stock_balances sb JOIN items i ON i.id = sb.item_id JOIN batches b ON b.id = sb.batch_id WHERE sb.qty > 0`);
  const workOrders = await q(`SELECT i.sku, w.qty::float8 AS "plannedQty", COALESCE(w.output_qty, 0)::float8 AS "outputQty" FROM work_orders w JOIN items i ON i.id = w.item_id WHERE w.status = 'completed'`);
  const dispatches = await q(`SELECT (SELECT sum(qty) FROM dispatch_lines WHERE dispatch_id = d.id)::float8 AS "requestedQty", COALESCE((SELECT sum(qty) FROM dispatch_allocations WHERE dispatch_id = d.id), 0)::float8 AS "shippedQty", d.created_at AS "createdAt", d.shipped_at AS "shippedAt" FROM dispatches d WHERE d.status IN ('shipped')`);
  const downtime = await q(`SELECT work_center AS "workCenter", reason, minutes::float8 AS minutes FROM downtime_events`);
  const kpis = (await pool.query(
    `SELECT (SELECT count(*)::int FROM purchase_orders WHERE status IN ('submitted','approved','partially_received')) AS open_pos,
            (SELECT COALESCE(sum(total), 0)::float8 FROM purchase_orders WHERE status IN ('submitted','approved','partially_received')) AS open_po_value,
            (SELECT COALESCE(sum(sb.qty * i.unit_cost), 0)::float8 FROM stock_balances sb JOIN items i ON i.id = sb.item_id) AS stock_value,
            (SELECT count(*)::int FROM work_orders WHERE status IN ('released','in_progress')) AS wos_active,
            (SELECT count(*)::int FROM work_orders WHERE status = 'planned') AS wos_planned,
            (SELECT count(*)::int FROM inspections WHERE status = 'pending') AS inspections_pending,
            (SELECT count(*)::int FROM batches WHERE quality_status = 'held') AS batches_held,
            (SELECT count(*)::int FROM dispatches WHERE status IN ('draft','ready')) AS dispatches_open,
            (SELECT count(*)::int FROM dispatches WHERE shipment_status = 'pending') AS shipments_pending,
            (SELECT count(*)::int FROM stock_adjustments WHERE status = 'pending') AS adjustments_pending`)).rows[0];
  const report = await ops.analytics({ poLines, stock, workOrders, dispatches, downtime });
  return { kpis, ...report };
}
export async function recordDowntime(ctx: Ctx, b: { workCenter: string; reason: string; minutes: number }) {
  const { rows } = await pool.query(`INSERT INTO downtime_events (work_center, reason, minutes, recorded_by) VALUES ($1,$2,$3,$4) RETURNING *`, [b.workCenter, b.reason, b.minutes, ctx.actorId]);
  return rows[0];
}

// ---- barcode / QR scan ---------------------------------------------------------------------------------------------------
/** Codes printed on labels: ITEM:<sku>, BATCH:<sku>:<batch no>, WH:<code>, WO:<number>. */
export const SCAN_FORMAT = /^(ITEM|BATCH|WH|WO):([A-Za-z0-9._-]{1,40})(?::([A-Za-z0-9._-]{1,40}))?$/;
export async function scan(scope: Scope, code: string) {
  const m = SCAN_FORMAT.exec(code.trim());
  if (!m) throw unprocessable('INVALID_CODE', 'Unrecognised code. Expected ITEM:<sku>, BATCH:<sku>:<batch>, WH:<code> or WO:<number>.');
  const [, type, a, b] = m;
  if (type === 'ITEM') {
    const r = (await pool.query(`SELECT i.id, i.sku, i.name, i.kind, i.base_unit FROM items i WHERE i.sku = $1`, [a])).rows[0];
    if (!r) throw notFound('Item');
    return { type: 'item', ...r };
  }
  if (type === 'BATCH') {
    if (!b) throw unprocessable('INVALID_CODE', 'A batch code needs a SKU and a batch number: BATCH:<sku>:<batch>.');
    const allowed = await allowedWarehouses(pool, scope);
    const r = (await pool.query(`SELECT b.id, b.batch_no, b.quality_status, i.sku, i.name,
          COALESCE((SELECT sum(sb.qty) FROM stock_balances sb WHERE sb.batch_id = b.id AND ($3::uuid[] IS NULL OR sb.warehouse_id = ANY($3))), 0)::float8 AS qty
        FROM batches b JOIN items i ON i.id = b.item_id WHERE i.sku = $1 AND b.batch_no = $2`, [a, b, allowed])).rows[0];
    if (!r) throw notFound('Batch');
    return { type: 'batch', ...r };
  }
  if (type === 'WH') {
    const r = (await pool.query(`SELECT id, code, name FROM warehouses WHERE code = $1 AND active`, [a])).rows[0];
    if (!r) throw notFound('Warehouse');
    await assertWarehouse(pool, scope, r.id);
    return { type: 'warehouse', ...r };
  }
  const r = (await pool.query(`SELECT w.id, w.number, w.status, w.qty::float8 AS qty, w.warehouse_id, i.sku FROM work_orders w JOIN items i ON i.id = w.item_id WHERE w.number = $1`, [a])).rows[0];
  if (!r) throw notFound('Work order');
  await assertWarehouse(pool, scope, r.warehouse_id).catch(() => { throw notFound('Work order'); });
  return { type: 'work_order', ...r };
}

// ---- CSV import / export -------------------------------------------------------------------------------------------------
/** Minimal RFC 4180 parser (quotes, escaped quotes, CRLF). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = '', quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); cell = '';
      if (row.some((x) => x.trim() !== '')) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim() !== '')) rows.push(row);
  return rows;
}
const itemRow = z.object({
  sku: z.string().regex(/^[A-Z0-9-]{2,30}$/, 'SKU: 2-30 capital letters, digits or -'),
  name: z.string().trim().min(1).max(120),
  kind: z.enum(['raw', 'finished']),
  base_unit: z.string().min(1),
  unit_cost: z.coerce.number().min(0).max(10_000_000),
  reorder_point: z.coerce.number().min(0).max(100_000_000),
  lead_time_days: z.coerce.number().int().min(0).max(365),
  inspect_on_receipt: z.enum(['true', 'false']).transform((v) => v === 'true'),
});
const HEADER = ['sku', 'name', 'kind', 'base_unit', 'unit_cost', 'reorder_point', 'lead_time_days', 'inspect_on_receipt'];
export const MAX_IMPORT_ROWS = 1000;
/** All-or-nothing: every row is validated first; if any row is bad nothing is written and the response lists each problem by row. */
export async function importItemsCsv(ctx: Ctx, text: string) {
  const rows = parseCsv(text);
  if (rows.length === 0) throw unprocessable('IMPORT_INVALID', 'The file is empty.');
  const header = rows[0].map((h) => h.trim().toLowerCase());
  if (HEADER.some((h, i) => header[i] !== h)) throw unprocessable('IMPORT_INVALID', `The header must be: ${HEADER.join(',')}`);
  if (rows.length - 1 > MAX_IMPORT_ROWS) throw unprocessable('IMPORT_TOO_LARGE', `At most ${MAX_IMPORT_ROWS} rows per file.`);
  const units = await loadUnits(pool);
  const existing = new Set((await pool.query('SELECT sku FROM items')).rows.map((r: any) => r.sku));
  const seen = new Set<string>();
  const errors: { row: number; message: string }[] = [];
  const good: z.infer<typeof itemRow>[] = [];
  rows.slice(1).forEach((cells, idx) => {
    const row = idx + 2; // spreadsheet row number (header is row 1)
    if (cells.length !== HEADER.length) return void errors.push({ row, message: `Expected ${HEADER.length} columns, found ${cells.length}.` });
    const parsed = itemRow.safeParse(Object.fromEntries(HEADER.map((h, i) => [h, cells[i].trim()])));
    if (!parsed.success) return void errors.push({ row, message: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ') });
    const v = parsed.data;
    if (!units.has(v.base_unit)) return void errors.push({ row, message: `Unknown unit "${v.base_unit}".` });
    if (existing.has(v.sku)) return void errors.push({ row, message: `SKU ${v.sku} already exists.` });
    if (seen.has(v.sku)) return void errors.push({ row, message: `SKU ${v.sku} appears twice in the file.` });
    seen.add(v.sku);
    good.push(v);
  });
  if (errors.length) throw unprocessable('IMPORT_INVALID', `${errors.length} row(s) are invalid. Nothing was imported.`, { errors: errors.slice(0, 50) });
  await withTransaction(async (db) => {
    for (const v of good) await createItem(ctx, { sku: v.sku, name: v.name, kind: v.kind, baseUnit: v.base_unit, unitCost: v.unit_cost, reorderPoint: v.reorder_point, leadTimeDays: v.lead_time_days, inspectOnReceipt: v.inspect_on_receipt }, db);
    await recordAudit(db, ctx, { action: 'items.import', entityType: 'item', after: { rows: good.length } });
  });
  return { imported: good.length };
}
/** Neutralises spreadsheet formula injection: a cell starting with = + - @ is prefixed with an apostrophe. */
const safeCell = (v: unknown) => {
  const s = String(v ?? '');
  const t = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t;
};
export async function exportStockCsv(scope: Scope) {
  const allowed = await allowedWarehouses(pool, scope);
  const { rows } = await pool.query(
    `SELECT i.sku, i.name, w.code AS warehouse, b.batch_no, b.quality_status, sb.qty::float8 AS qty, i.base_unit FROM stock_balances sb JOIN items i ON i.id = sb.item_id JOIN warehouses w ON w.id = sb.warehouse_id JOIN batches b ON b.id = sb.batch_id
      WHERE sb.qty > 0 AND ($1::uuid[] IS NULL OR sb.warehouse_id = ANY($1)) ORDER BY i.sku, w.code, b.batch_no`, [allowed]);
  const cols = ['sku', 'name', 'warehouse', 'batch_no', 'quality_status', 'qty', 'base_unit'];
  return [cols.join(','), ...rows.map((r: any) => cols.map((c) => safeCell(r[c])).join(','))].join('\n') + '\n';
}

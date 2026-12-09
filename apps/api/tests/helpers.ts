import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { pool } from '../src/db/pool.js';
import { withTransaction } from '../src/db/tx.js';
import { postStock } from '../src/modules/supply/service.js';

export const app = createApp();
const tokens = new Map<string, string>();

export async function as(email: string) {
  if (!tokens.has(email)) {
    const login = await request(app).post('/api/v1/auth/login').send({ email, password: 'Password123!' });
    let data = login.body.data;
    if (data.mfaRequired) {
      const v = await request(app).post('/api/v1/auth/mfa/verify').send({ challengeId: data.challengeId, code: data.devCode });
      data = v.body.data;
    }
    tokens.set(email, data.accessToken);
  }
  const t = tokens.get(email)!;
  const h = (r: request.Test) => r.set('Authorization', `Bearer ${t}`);
  return {
    get: (p: string) => h(request(app).get(`/api/v1${p}`)),
    post: (p: string, body: object = {}, headers: Record<string, string> = {}) => h(request(app).post(`/api/v1${p}`).set(headers).send(body)),
    patch: (p: string, body: object = {}) => h(request(app).patch(`/api/v1${p}`).send(body)),
    csv: (p: string, text: string) => h(request(app).post(`/api/v1${p}`).set('Content-Type', 'text/csv').send(text)),
  };
}
export const PROC1 = 'proc1@supplysphere.test', PROC2 = 'proc2@supplysphere.test', SUP1 = 'supplier1@supplysphere.test', SUP2 = 'supplier2@supplysphere.test',
  WH1 = 'wh1@supplysphere.test', WH2 = 'wh2@supplysphere.test', PLANNER = 'planner1@supplysphere.test', QI = 'qi1@supplysphere.test', FIN = 'fin1@supplysphere.test';

export const q = async <T = any>(sql: string, p: unknown[] = []): Promise<T[]> => (await pool.query(sql, p)).rows; // eslint-disable-line @typescript-eslint/no-explicit-any
export const key = () => `k-${randomUUID()}`;
export const whId = async (code: string) => (await q('SELECT id FROM warehouses WHERE code = $1', [code]))[0].id as string;
export const supplierId = async (code: string) => (await q('SELECT id FROM suppliers WHERE code = $1', [code]))[0].id as string;
export const userId = async (email: string) => (await q('SELECT id FROM users WHERE email = $1', [email]))[0].id as string;
const sku = () => `T-${randomUUID().slice(0, 8).toUpperCase()}`;

/** An isolated item (each test makes its own, so tests never fight over the same stock). */
export async function mkItem(o: { kind?: 'raw' | 'finished'; unit?: string; cost?: number; inspect?: boolean; reorder?: number } = {}) {
  const s = sku();
  const id = (await q(`INSERT INTO items (sku, name, kind, base_unit, unit_cost, reorder_point, inspect_on_receipt) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [s, `Test item ${s}`, o.kind ?? 'raw', o.unit ?? 'kg', o.cost ?? 10, o.reorder ?? 0, o.inspect ?? false]))[0].id as string;
  return { id, sku: s };
}
/** Puts stock on the shelf through the real ledger function. Returns the batch id. */
export async function stockIn(itemId: string, warehouseId: string, qty: number, status: 'released' | 'quarantine' | 'held' = 'released', ageDays = 0) {
  const batchId = (await q(`INSERT INTO batches (item_id, batch_no, source, quality_status, created_at) VALUES ($1,$2,'adjustment',$3, now() - make_interval(days => $4)) RETURNING id`, [itemId, `B-${randomUUID().slice(0, 8)}`, status, ageDays]))[0].id as string;
  await withTransaction((db) => postStock(db, { itemId, warehouseId, batchId, delta: qty, kind: 'opening', refType: 'test', refId: 't' }));
  return batchId;
}
export const onHand = async (itemId: string, warehouseId?: string) =>
  Number((await q(`SELECT COALESCE(sum(qty),0) AS n FROM stock_balances WHERE item_id = $1 AND ($2::uuid IS NULL OR warehouse_id = $2)`, [itemId, warehouseId ?? null]))[0].n);
export const reservedQty = async (itemId: string) => Number((await q(`SELECT COALESCE(sum(qty),0) AS n FROM material_reservations WHERE item_id = $1 AND status = 'active'`, [itemId]))[0].n);

/** Approved purchase order through the real API. */
export async function approvedPo(lines: { itemId: string; qty: number; unit?: string; price?: number }[], supplier = 'ACME', as_ = PROC1) {
  const pr = await as(as_);
  const po = await pr.post('/purchase-orders', { supplierId: await supplierId(supplier), lines: lines.map((l) => ({ itemId: l.itemId, qty: l.qty, unit: l.unit ?? 'kg', unitPrice: l.price ?? 10 })) });
  if (po.status !== 201) throw new Error(`po ${po.status} ${JSON.stringify(po.body)}`);
  const id = po.body.data.id as string;
  for (const step of ['submit', 'approve']) {
    const r = await pr.post(`/purchase-orders/${id}/${step}`);
    if (r.status !== 200) throw new Error(`${step} ${r.status} ${JSON.stringify(r.body)}`);
  }
  const detail = (await pr.get(`/purchase-orders/${id}`)).body.data;
  return { id, lines: detail.lines as { id: string; lineNo: number }[] };
}
/** A finished item with an ACTIVE BOM made from the given raw components (qty per 1 finished piece). */
export async function mkProduct(components: { itemId: string; qty: number; unit?: string; scrapPct?: number }[], outputQty = 1) {
  const fg = await mkItem({ kind: 'finished', unit: 'pcs', cost: 500 });
  const pl = await as(PLANNER);
  const bom = await pl.post('/boms', { itemId: fg.id, outputQty, lines: components.map((c) => ({ componentId: c.itemId, qty: c.qty, unit: c.unit ?? 'kg', scrapPct: c.scrapPct ?? 0 })) });
  if (bom.status !== 201) throw new Error(`bom ${bom.status} ${JSON.stringify(bom.body)}`);
  const act = await pl.post(`/boms/${bom.body.data.id}/activate`);
  if (act.status !== 200) throw new Error(`activate ${act.status} ${JSON.stringify(act.body)}`);
  return { ...fg, bomId: bom.body.data.id as string };
}
export async function mkWorkOrder(itemId: string, qty: number, warehouse = 'WH-A') {
  const r = await (await as(PLANNER)).post('/work-orders', { itemId, qty, warehouseId: await whId(warehouse) });
  if (r.status !== 201) throw new Error(`wo ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data.id as string;
}

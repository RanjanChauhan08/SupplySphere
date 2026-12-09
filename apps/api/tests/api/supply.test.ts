/* eslint-disable @typescript-eslint/no-explicit-any -- response bodies in tests */
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { app, approvedPo, as, FIN, key, mkItem, mkProduct, mkWorkOrder, onHand, PLANNER, PROC1, PROC2, q, QI, reservedQty, stockIn, SUP1, SUP2, supplierId, WH1, whId } from '../helpers.js';

const A = () => whId('WH-A');

describe('access and validation', () => {
  it('rejects anonymous access and bad input with safe errors', async () => {
    expect((await request(app).get('/api/v1/items')).status).toBe(401);
    const proc = await as(PROC1);
    const bad = await proc.post('/purchase-orders', { supplierId: 'nope', lines: [] });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('VALIDATION_ERROR');
    expect(JSON.stringify(bad.body)).not.toMatch(/stack|node_modules/);
  });
  it('keeps each role to its job', async () => {
    const it1 = await mkItem();
    expect((await (await as(WH1)).post('/purchase-orders', { supplierId: await supplierId('ACME'), lines: [{ itemId: it1.id, qty: 1, unit: 'kg', unitPrice: 1 }] })).status).toBe(403);
    expect((await (await as(PROC1)).post('/goods-receipts', {})).status).toBe(403);
    expect((await (await as(PLANNER)).post('/inspections/00000000-0000-4000-8000-000000000000/decision', { result: 'passed' })).status).toBe(403);
    expect((await (await as(QI)).post('/work-orders', {})).status).toBe(403);
    expect((await (await as(SUP1)).get('/stock')).status).toBe(403);
    expect((await (await as(PROC1)).get('/audit')).status).toBe(403);
    expect((await (await as(FIN)).get('/audit')).status).toBe(200);
  });
  it('limits a warehouse operator to the assigned warehouse (foreign records are 404)', async () => {
    const item = await mkItem();
    const b = await whId('WH-B');
    await stockIn(item.id, b, 10);
    const wh1 = await as(WH1);
    const stock = (await wh1.get('/stock')).body.data as any[];
    expect(stock.every((r) => r.warehouse === 'WH-A')).toBe(true);
    const po = await approvedPo([{ itemId: item.id, qty: 10 }]);
    const r = await wh1.post('/goods-receipts', { poId: po.id, deliveryNote: 'DN-FOREIGN', warehouseId: b, lines: [{ poLineId: po.lines[0].id, qty: 10, unit: 'kg' }] });
    expect(r.status).toBe(404);
  });
});

describe('units and BOMs (A12)', () => {
  it('converts units and refuses mass-to-volume', async () => {
    const pl = await as(PLANNER);
    expect((await pl.get('/units/convert?qty=2500&from=g&to=kg')).body.data.result).toBe(2.5);
    expect((await pl.get('/units/convert?qty=2&from=dozen&to=pcs')).body.data.result).toBe(24);
    const bad = await pl.get('/units/convert?qty=1&from=kg&to=l');
    expect(bad.status).toBe(422);
    expect(bad.body.error.code).toBe('UNIT_MISMATCH');
  });
  it('calculates BOM requirements with scrap and unit conversion, rounded up', async () => {
    const steel = await mkItem({ unit: 'kg' });
    const paint = await mkItem({ unit: 'l' });
    const fg = await mkProduct([{ itemId: steel.id, qty: 5, unit: 'kg', scrapPct: 5 }, { itemId: paint.id, qty: 500, unit: 'ml' }], 10);
    const r = (await (await as(PLANNER)).get(`/boms/${fg.bomId}/requirements?qty=100`)).body.data.requirements as any[];
    expect(r.find((x) => x.sku === steel.sku).required).toBe(52.5); // 100/10 * 5 * 1.05
    expect(r.find((x) => x.sku === paint.sku).required).toBe(5); // 100/10 * 0.5 l
  });
  it('validates a BOM before activation and keeps older work orders on their frozen version', async () => {
    const raw = await mkItem({ unit: 'kg' });
    const vol = await mkItem({ unit: 'l' });
    const fg = await mkItem({ kind: 'finished', unit: 'pcs' });
    const pl = await as(PLANNER);
    const bad = await pl.post('/boms', { itemId: fg.id, outputQty: 1, lines: [{ componentId: vol.id, qty: 2, unit: 'kg' }] });
    expect(bad.status).toBe(201);
    const act = await pl.post(`/boms/${bad.body.data.id}/activate`);
    expect(act.status).toBe(422);
    expect(act.body.error.code).toBe('BOM_INVALID');
    expect(JSON.stringify(act.body.error.details.issues)).toMatch(/Cannot convert/);
    expect((await pl.post('/boms', { itemId: raw.id, outputQty: 1, lines: [{ componentId: vol.id, qty: 1, unit: 'l' }] })).status).toBe(422); // raw item cannot own a BOM
    expect((await pl.post('/work-orders', { itemId: fg.id, qty: 5, warehouseId: await A() })).body.error.code).toBe('NO_ACTIVE_BOM');
    const p = await mkProduct([{ itemId: raw.id, qty: 2 }]);
    const wo = await mkWorkOrder(p.id, 10);
    const v2 = (await pl.post('/boms', { itemId: p.id, outputQty: 1, lines: [{ componentId: raw.id, qty: 3, unit: 'kg' }] })).body.data.id;
    expect((await pl.post(`/boms/${v2}/activate`)).status).toBe(200);
    expect((await pl.get(`/boms/${p.bomId}`)).body.data.status).toBe('retired');
    expect((await pl.get(`/work-orders/${wo}`)).body.data.requirements[0].required).toBe(20); // still version 1: 10 x 2
  });
});

describe('purchasing and supplier access', () => {
  it('enforces the approval limit and the state machine', async () => {
    const item = await mkItem();
    const proc = await as(PROC1);
    const mk = async (price: number) => (await proc.post('/purchase-orders', { supplierId: await supplierId('ACME'), lines: [{ itemId: item.id, qty: 100, unit: 'kg', unitPrice: price }] })).body.data.id as string;
    const small = await mk(100); // 10,000
    expect((await proc.post(`/purchase-orders/${small}/approve`)).status).toBe(409); // draft cannot be approved
    await proc.post(`/purchase-orders/${small}/submit`);
    expect((await proc.post(`/purchase-orders/${small}/approve`)).status).toBe(200);
    const big = await mk(5000); // 500,000: over the limit
    await proc.post(`/purchase-orders/${big}/submit`);
    const denied = await proc.post(`/purchase-orders/${big}/approve`);
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe('APPROVAL_LIMIT_EXCEEDED');
    expect((await (await as(FIN)).post(`/purchase-orders/${big}/approve`)).status).toBe(200);
    expect((await proc.post(`/purchase-orders/${big}/cancel`)).status).toBe(200); // an approved order that has received nothing can still be cancelled
    expect((await proc.post(`/purchase-orders/${big}/cancel`)).status).toBe(409); // but not twice
  });
  it('sends an approved order to the supplier API and survives a supplier outage', async () => {
    const item = await mkItem();
    const ok = await approvedPo([{ itemId: item.id, qty: 5 }]);
    expect((await (await as(PROC1)).get(`/purchase-orders/${ok.id}`)).body.data.supplierRef).toMatch(/^SO-/);
    await q(`INSERT INTO suppliers (code, name) VALUES ('SUP-DOWN','Unreachable supplier') ON CONFLICT DO NOTHING`);
    const down = await approvedPo([{ itemId: item.id, qty: 5 }], 'SUP-DOWN');
    expect((await (await as(PROC1)).get(`/purchase-orders/${down.id}`)).body.data.supplierRef).toBeNull(); // approval still succeeded
    expect(Number((await q(`SELECT count(*)::int AS n FROM outbox_events WHERE type = 'notify_supplier' AND payload->>'poId' = $1`, [down.id]))[0].n)).toBe(1); // queued for retry
  });
  it('shows a supplier only its own orders and lets it acknowledge', async () => {
    const item = await mkItem();
    const mine = await approvedPo([{ itemId: item.id, qty: 5 }], 'ACME');
    const other = await approvedPo([{ itemId: item.id, qty: 5 }], 'BRIGHT');
    const s1 = await as(SUP1);
    const list = (await s1.get('/purchase-orders?limit=100')).body.data as any[];
    expect(list.some((p) => p.id === mine.id)).toBe(true);
    expect(list.some((p) => p.id === other.id)).toBe(false);
    expect((await s1.get(`/purchase-orders/${other.id}`)).status).toBe(404);
    expect((await s1.post(`/purchase-orders/${other.id}/acknowledge`)).status).toBe(404);
    expect((await s1.post(`/purchase-orders/${mine.id}/acknowledge`)).status).toBe(200);
    expect((await s1.post(`/purchase-orders/${mine.id}/approve`)).status).toBe(403);
    expect((await (await as(SUP2)).post(`/purchase-orders/${mine.id}/acknowledge`)).status).toBe(404);
  });
  it('replays an Idempotency-Key instead of creating a second order', async () => {
    const item = await mkItem();
    const proc = await as(PROC1);
    const body = { supplierId: await supplierId('ACME'), lines: [{ itemId: item.id, qty: 1, unit: 'kg', unitPrice: 1 }] };
    const k = key();
    const a = await proc.post('/purchase-orders', body, { 'Idempotency-Key': k });
    const b = await proc.post('/purchase-orders', body, { 'Idempotency-Key': k });
    expect(a.status).toBe(201);
    expect(b.body.data.id).toBe(a.body.data.id);
  });
});

describe('goods receipt (A12)', () => {
  it('posts stock, tracks the order status and keeps the ledger consistent', async () => {
    const item = await mkItem();
    const po = await approvedPo([{ itemId: item.id, qty: 100 }]);
    const wh = await as(WH1);
    const first = await wh.post('/goods-receipts', { poId: po.id, deliveryNote: 'DN-1', warehouseId: await A(), lines: [{ poLineId: po.lines[0].id, qty: 40, unit: 'kg' }] });
    expect(first.status).toBe(201);
    expect(first.body.data.poStatus).toBe('partially_received');
    expect(await onHand(item.id)).toBe(40);
    const second = await wh.post('/goods-receipts', { poId: po.id, deliveryNote: 'DN-2', warehouseId: await A(), lines: [{ poLineId: po.lines[0].id, qty: 60, unit: 'kg' }] });
    expect(second.body.data.poStatus).toBe('received');
    expect(await onHand(item.id)).toBe(100);
    expect((await (await as(WH1)).get('/stock/reconcile')).body.data.consistent).toBe(true);
  });
  it('refuses a duplicate delivery note and a replayed receipt posts no stock', async () => {
    const item = await mkItem();
    const po = await approvedPo([{ itemId: item.id, qty: 100 }]);
    const wh = await as(WH1);
    const body = { poId: po.id, deliveryNote: 'DN-DUP', warehouseId: await A(), lines: [{ poLineId: po.lines[0].id, qty: 10, unit: 'kg' }] };
    expect((await wh.post('/goods-receipts', body)).status).toBe(201);
    const dup = await wh.post('/goods-receipts', body);
    expect(dup.status).toBe(409);
    expect(dup.body.error.code).toBe('DUPLICATE_RECEIPT');
    expect(await onHand(item.id)).toBe(10);
  });
  it('lets exactly one of several simultaneous duplicate receipts through', async () => {
    const item = await mkItem();
    const po = await approvedPo([{ itemId: item.id, qty: 100 }]);
    const wh = await as(WH1);
    const body = { poId: po.id, deliveryNote: 'DN-RACE', warehouseId: await A(), lines: [{ poLineId: po.lines[0].id, qty: 10, unit: 'kg' }] };
    const results = await Promise.all([1, 2, 3, 4, 5].map(() => wh.post('/goods-receipts', body)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(results.filter((r) => r.status === 409)).toHaveLength(4);
    expect(await onHand(item.id)).toBe(10);
  });
  it('enforces the over-receipt tolerance and converts the delivered unit', async () => {
    const item = await mkItem({ unit: 'kg' });
    const po = await approvedPo([{ itemId: item.id, qty: 100 }]);
    const wh = await as(WH1);
    const over = await wh.post('/goods-receipts', { poId: po.id, deliveryNote: 'DN-OVER', warehouseId: await A(), lines: [{ poLineId: po.lines[0].id, qty: 106000, unit: 'g' }] });
    expect(over.status).toBe(422);
    expect(over.body.error.code).toBe('OVER_RECEIPT');
    const ok = await wh.post('/goods-receipts', { poId: po.id, deliveryNote: 'DN-OK', warehouseId: await A(), lines: [{ poLineId: po.lines[0].id, qty: 104500, unit: 'g' }] });
    expect(ok.status).toBe(201); // 104.5 kg is within +5%
    expect(await onHand(item.id)).toBe(104.5);
    expect((await wh.post('/goods-receipts', { poId: po.id, deliveryNote: 'DN-LATE', warehouseId: await A(), lines: [{ poLineId: po.lines[0].id, qty: 1, unit: 'kg' }] })).status).toBe(409); // order already complete
  });
  it('quarantines inspected items until quality passes them', async () => {
    const item = await mkItem({ inspect: true });
    const po = await approvedPo([{ itemId: item.id, qty: 50 }]);
    const r = await (await as(WH1)).post('/goods-receipts', { poId: po.id, deliveryNote: 'DN-QC', warehouseId: await A(), lines: [{ poLineId: po.lines[0].id, qty: 50, unit: 'kg' }] });
    expect(r.body.data.lines[0].qualityStatus).toBe('quarantine');
    const insp = (await q(`SELECT id FROM inspections WHERE batch_id = $1`, [r.body.data.lines[0].batchId]))[0];
    const pl = await as(PLANNER);
    expect((await pl.get(`/work-orders`)).status).toBe(200);
    expect((await (await as(WH1)).post(`/inspections/${insp.id}/decision`, { result: 'passed' })).status).toBe(403);
    const qi = await as(QI);
    expect((await qi.post(`/inspections/${insp.id}/decision`, { result: 'passed' })).status).toBe(200);
    expect((await qi.post(`/inspections/${insp.id}/decision`, { result: 'passed' })).status).toBe(409); // already decided
    expect((await q('SELECT quality_status FROM batches WHERE id = $1', [r.body.data.lines[0].batchId]))[0].quality_status).toBe('released');
  });
});

describe('stock ledger and adjustments', () => {
  it('cannot go negative and cannot be rewritten', async () => {
    const item = await mkItem();
    const batch = await stockIn(item.id, await A(), 5);
    await expect(q('UPDATE stock_balances SET qty = -1 WHERE batch_id = $1', [batch])).rejects.toThrow();
    await expect(q('UPDATE stock_ledger SET note = $1 WHERE batch_id = $2', ['x', batch])).rejects.toThrow(/append-only/);
    await expect(q('DELETE FROM stock_ledger WHERE batch_id = $1', [batch])).rejects.toThrow(/append-only/);
  });
  it('applies approval limits to adjustments and blocks self-approval', async () => {
    const item = await mkItem({ cost: 1000 });
    const batch = await stockIn(item.id, await A(), 100);
    const wh = await as(WH1);
    const base = { itemId: item.id, warehouseId: await A(), batchId: batch, reason: 'Cycle count difference' };
    const small = await wh.post('/stock-adjustments', { ...base, qtyDelta: -2 }); // value 2,000: auto-approved
    expect(small.body.data.status).toBe('approved');
    expect(await onHand(item.id)).toBe(98);
    const big = await wh.post('/stock-adjustments', { ...base, qtyDelta: -20 }); // value 20,000: needs approval
    expect(big.body.data.status).toBe('pending');
    expect(await onHand(item.id)).toBe(98);
    expect((await wh.post(`/stock-adjustments/${big.body.data.id}/approve`)).status).toBe(403);
    const fin = await as(FIN);
    expect((await fin.post(`/stock-adjustments/${big.body.data.id}/approve`)).status).toBe(200);
    expect(await onHand(item.id)).toBe(78);
    expect((await fin.post(`/stock-adjustments/${big.body.data.id}/approve`)).status).toBe(409);
    const tooMuch = await wh.post('/stock-adjustments', { ...base, qtyDelta: -500 }); // pending, but approval must fail safely
    const fail = await fin.post(`/stock-adjustments/${tooMuch.body.data.id}/approve`);
    expect(fail.status).toBe(409);
    expect(fail.body.error.code).toBe('INSUFFICIENT_STOCK');
    expect(await onHand(item.id)).toBe(78);
    expect((await q(`SELECT count(*)::int AS n FROM audit_events WHERE entity_type = 'stock_adjustment' AND entity_id = $1`, [big.body.data.id]))[0].n).toBeGreaterThanOrEqual(2);
  });
});

describe('work orders, reservations and the capstone challenge', () => {
  it('reserves materials, then consumes and produces', async () => {
    const steel = await mkItem();
    const bolt = await mkItem({ unit: 'pcs' });
    const fg = await mkProduct([{ itemId: steel.id, qty: 2, unit: 'kg' }, { itemId: bolt.id, qty: 4, unit: 'pcs' }]);
    await stockIn(steel.id, await A(), 100);
    await stockIn(bolt.id, await A(), 200);
    const wo = await mkWorkOrder(fg.id, 10);
    const pl = await as(PLANNER);
    expect((await pl.post(`/work-orders/${wo}/release`)).status).toBe(200);
    expect(await reservedQty(steel.id)).toBe(20);
    expect(await reservedQty(bolt.id)).toBe(40);
    const wh = await as(WH1);
    expect((await wh.post(`/work-orders/${wo}/start`)).status).toBe(200);
    expect(await onHand(steel.id)).toBe(80);
    expect(await reservedQty(steel.id)).toBe(0);
    expect((await wh.post(`/work-orders/${wo}/complete`, { outputQty: 12 })).status).toBe(422); // > 110% of plan
    const done = await wh.post(`/work-orders/${wo}/complete`, { outputQty: 10 });
    expect(done.status).toBe(200);
    expect(await onHand(fg.id)).toBe(10);
    const outBatch = (await q('SELECT quality_status FROM batches WHERE id = $1', [done.body.data.outputBatchId]))[0];
    expect(outBatch.quality_status).toBe('quarantine'); // finished goods wait for final inspection
    expect((await q(`SELECT count(*)::int AS n FROM inspections WHERE batch_id = $1 AND kind = 'final' AND status = 'pending'`, [done.body.data.outputBatchId]))[0].n).toBe(1);
    expect((await wh.post(`/work-orders/${wo}/cancel`)).status).toBe(403); // warehouse cannot cancel; planner can, but not after completion
    expect((await pl.post(`/work-orders/${wo}/cancel`)).status).toBe(409);
  });
  it('reports every shortage and reserves nothing when material is short', async () => {
    const a = await mkItem();
    const b = await mkItem();
    const fg = await mkProduct([{ itemId: a.id, qty: 1 }, { itemId: b.id, qty: 1 }]);
    await stockIn(a.id, await A(), 100);
    await stockIn(b.id, await A(), 5);
    const wo = await mkWorkOrder(fg.id, 10);
    const r = await (await as(PLANNER)).post(`/work-orders/${wo}/release`);
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('INSUFFICIENT_STOCK');
    expect(r.body.error.details.shortages).toHaveLength(1);
    expect(r.body.error.details.shortages[0].shortBy).toBe(5);
    expect(await reservedQty(a.id)).toBe(0);
    expect((await q('SELECT status FROM work_orders WHERE id = $1', [wo]))[0].status).toBe('planned');
  });
  it('never over-allocates when many work orders compete for the same material', async () => {
    const steel = await mkItem();
    const fg = await mkProduct([{ itemId: steel.id, qty: 4, unit: 'kg' }]);
    await stockIn(steel.id, await A(), 100); // enough for exactly 2 orders of 10 pcs (40 kg each) -- not 3
    const orders = await Promise.all([1, 2, 3, 4, 5, 6].map(() => mkWorkOrder(fg.id, 10)));
    const pl = await as(PLANNER);
    const results = await Promise.all(orders.map((id) => pl.post(`/work-orders/${id}/release`)));
    expect(results.filter((r) => r.status === 200)).toHaveLength(2);
    expect(results.filter((r) => r.status === 409).every((r) => r.body.error.code === 'INSUFFICIENT_STOCK')).toBe(true);
    expect(await reservedQty(steel.id)).toBe(80);
    expect(await reservedQty(steel.id)).toBeLessThanOrEqual(await onHand(steel.id));
    expect((await (await as(WH1)).get('/stock/reconcile')).body.data.consistent).toBe(true);
  });
  it('releases reservations when an order is cancelled so others can use the material', async () => {
    const steel = await mkItem();
    const fg = await mkProduct([{ itemId: steel.id, qty: 1 }]);
    await stockIn(steel.id, await A(), 10);
    const pl = await as(PLANNER);
    const w1 = await mkWorkOrder(fg.id, 10), w2 = await mkWorkOrder(fg.id, 10);
    expect((await pl.post(`/work-orders/${w1}/release`)).status).toBe(200);
    expect((await pl.post(`/work-orders/${w2}/release`)).status).toBe(409);
    expect((await pl.post(`/work-orders/${w1}/cancel`)).status).toBe(200);
    expect((await pl.post(`/work-orders/${w2}/release`)).status).toBe(200);
  });
  it('respects a quality hold placed after reservation (nothing is issued)', async () => {
    const steel = await mkItem();
    const fg = await mkProduct([{ itemId: steel.id, qty: 1 }]);
    const batch = await stockIn(steel.id, await A(), 10);
    const wo = await mkWorkOrder(fg.id, 10);
    const pl = await as(PLANNER), qi = await as(QI), wh = await as(WH1);
    await pl.post(`/work-orders/${wo}/release`);
    expect((await qi.post(`/batches/${batch}/hold`, { reason: 'Contamination suspected' })).status).toBe(200);
    const blocked = await wh.post(`/work-orders/${wo}/start`);
    expect(blocked.status).toBe(409);
    expect(blocked.body.error.code).toBe('RESERVED_STOCK_UNAVAILABLE');
    expect(await onHand(steel.id)).toBe(10);
    expect((await q('SELECT status FROM work_orders WHERE id = $1', [wo]))[0].status).toBe('released');
    expect((await qi.post(`/batches/${batch}/release`)).status).toBe(200);
    expect((await wh.post(`/work-orders/${wo}/start`)).status).toBe(200);
    expect((await pl.post(`/batches/${batch}/hold`, { reason: 'not my job' })).status).toBe(403);
  });
  it('holds block availability for new reservations too', async () => {
    const steel = await mkItem();
    const fg = await mkProduct([{ itemId: steel.id, qty: 1 }]);
    const batch = await stockIn(steel.id, await A(), 10);
    await (await as(QI)).post(`/batches/${batch}/hold`, { reason: 'Supplier recall notice' });
    const wo = await mkWorkOrder(fg.id, 5);
    expect((await (await as(PLANNER)).post(`/work-orders/${wo}/release`)).status).toBe(409);
  });
});

describe('batch traceability and dispatch', () => {
  it('traces a raw batch forward to the customer and a finished batch back to its inputs', async () => {
    const steel = await mkItem({ unit: 'kg' });
    const fg = await mkProduct([{ itemId: steel.id, qty: 2 }]);
    const rawBatch = await stockIn(steel.id, await A(), 100);
    const wo = await mkWorkOrder(fg.id, 10);
    const pl = await as(PLANNER), wh = await as(WH1), qi = await as(QI);
    await pl.post(`/work-orders/${wo}/release`);
    await wh.post(`/work-orders/${wo}/start`);
    const done = (await wh.post(`/work-orders/${wo}/complete`, { outputQty: 10 })).body.data;
    const insp = (await q(`SELECT id FROM inspections WHERE batch_id = $1`, [done.outputBatchId]))[0];
    await qi.post(`/inspections/${insp.id}/decision`, { result: 'passed' });
    const d = (await wh.post('/dispatches', { customer: 'Test Customer', warehouseId: await A(), lines: [{ itemId: fg.id, qty: 4 }] })).body.data;
    expect((await wh.post(`/dispatches/${d.id}/ready`)).status).toBe(200);
    expect((await wh.post(`/dispatches/${d.id}/ship`)).status).toBe(200);
    const fwd = (await qi.get(`/batches/${rawBatch}/trace`)).body.data;
    expect(fwd.usedIn[0].outputBatchId).toBe(done.outputBatchId);
    expect(fwd.usedIn[0].dispatched[0].customer).toBe('Test Customer');
    const back = (await qi.get(`/batches/${done.outputBatchId}/trace`)).body.data;
    expect(back.producedBy.inputs[0].batchId).toBe(rawBatch);
    expect(back.dispatchedTo[0].qty).toBe(4);
  });
  it('dispatches only released stock, books the carrier once, and never ships twice', async () => {
    const fg = await mkItem({ kind: 'finished', unit: 'pcs' });
    await stockIn(fg.id, await A(), 20, 'quarantine');
    const wh = await as(WH1);
    const d = (await wh.post('/dispatches', { customer: 'Acme Buyer', warehouseId: await A(), lines: [{ itemId: fg.id, qty: 5 }] })).body.data;
    const notReady = await wh.post(`/dispatches/${d.id}/ready`);
    expect(notReady.status).toBe(409);
    expect(notReady.body.error.code).toBe('NOT_DISPATCH_READY');
    await stockIn(fg.id, await A(), 20, 'released');
    expect((await wh.post(`/dispatches/${d.id}/ready`)).status).toBe(200);
    const [s1, s2] = await Promise.all([wh.post(`/dispatches/${d.id}/ship`), wh.post(`/dispatches/${d.id}/ship`)]);
    expect([s1.status, s2.status]).toEqual([200, 200]);
    expect(await onHand(fg.id)).toBe(35); // 40 on hand - 5 shipped, exactly once
    expect(s1.body.data.trackingNo ?? s2.body.data.trackingNo).toMatch(/^TRK/);
    expect((await wh.post(`/dispatches/${d.id}/cancel`)).status).toBe(409);
  });
  it('keeps stock right when the carrier is down and books the shipment later', async () => {
    const fg = await mkItem({ kind: 'finished', unit: 'pcs' });
    await stockIn(fg.id, await A(), 10);
    const wh = await as(WH1);
    const d = (await wh.post('/dispatches', { customer: 'Late Buyer', warehouseId: await A(), carrier: 'sandbox-down', lines: [{ itemId: fg.id, qty: 3 }] })).body.data;
    await wh.post(`/dispatches/${d.id}/ready`);
    const shipped = await wh.post(`/dispatches/${d.id}/ship`);
    expect(shipped.status).toBe(200);
    expect(shipped.body.data.shipmentStatus).toBe('pending');
    expect(await onHand(fg.id)).toBe(7);
    await q(`UPDATE dispatches SET carrier = 'sandbox-express', shipped_at = now() - interval '5 minutes' WHERE id = $1`, [d.id]);
    const run = await (await as(FIN)).post('/jobs/retry-shipments/run');
    expect(run.body.data.booked).toBeGreaterThanOrEqual(1);
    expect((await wh.get(`/dispatches/${d.id}`)).body.data.shipmentStatus).toBe('booked');
    expect(await onHand(fg.id)).toBe(7);
  });
});

describe('integrations, planning and reports', () => {
  it('resolves scan codes and rejects junk', async () => {
    const item = await mkItem();
    const batch = await stockIn(item.id, await A(), 12);
    const b = (await q('SELECT batch_no FROM batches WHERE id = $1', [batch]))[0].batch_no;
    const wh = await as(WH1);
    const r = await wh.post('/scan', { code: `BATCH:${item.sku}:${b}` });
    expect(r.body.data).toMatchObject({ type: 'batch', sku: item.sku, qty: 12, qualityStatus: 'released' });
    expect((await wh.post('/scan', { code: `ITEM:${item.sku}` })).body.data.type).toBe('item');
    expect((await wh.post('/scan', { code: 'WH:WH-B' })).status).toBe(404); // not their warehouse
    expect((await wh.post('/scan', { code: "ITEM:x'; DROP TABLE items;--" })).status).toBe(422);
  });
  it('imports items from CSV all-or-nothing and exports stock safely', async () => {
    const proc = await as(PROC1);
    const s = Date.now().toString(36).toUpperCase();
    const header = 'sku,name,kind,base_unit,unit_cost,reorder_point,lead_time_days,inspect_on_receipt';
    const bad = await proc.csv('/imports/items', `${header}\nIMP-${s}-1,Good,raw,kg,10,5,3,false\nIMP-${s}-2,Bad unit,raw,furlong,10,5,3,false\nbad sku,Bad sku,raw,kg,1,1,1,false`);
    expect(bad.status).toBe(422);
    expect(bad.body.error.details.errors.map((e: any) => e.row)).toEqual([3, 4]);
    expect((await q('SELECT count(*)::int AS n FROM items WHERE sku = $1', [`IMP-${s}-1`]))[0].n).toBe(0); // nothing imported
    const ok = await proc.csv('/imports/items', `${header}\nIMP-${s}-1,"Steel, 12mm",raw,kg,10,5,3,false\nIMP-${s}-2,Paint,raw,l,12.5,2,4,true\n`);
    expect(ok.status).toBe(201);
    expect(ok.body.data.imported).toBe(2);
    expect((await proc.csv('/imports/items', `${header}\nIMP-${s}-1,Again,raw,kg,1,1,1,false`)).status).toBe(422); // duplicate SKU
    expect((await (await as(WH1)).csv('/imports/items', header)).status).toBe(403);
    const evil = await mkItem();
    await q(`UPDATE items SET name = '=HYPERLINK("http://x")' WHERE id = $1`, [evil.id]);
    await stockIn(evil.id, await A(), 1);
    const csv = (await (await as(FIN)).get('/exports/stock.csv')).text;
    expect(csv).toContain("'=HYPERLINK");
    expect(csv.split('\n')[0]).toBe('sku,name,warehouse,batch_no,quality_status,qty,base_unit');
  });
  it('plans materials with explained assumptions', async () => {
    const r = await (await as(PLANNER)).post('/planning/mrp', { horizonDays: 14, capacityUnitsPerDay: 20 });
    expect(r.status).toBe(200);
    expect(r.body.data.assumptions.length).toBeGreaterThan(0);
    expect(r.body.data.forecasts.some((f: any) => f.sku === 'BRACKET-A' && f.explain.includes('shipped'))).toBe(true);
    expect((await (await as(WH1)).post('/planning/mrp', {})).status).toBe(403);
  });
  it('reports supplier performance, ageing, yield, fulfilment and downtime', async () => {
    const r = (await (await as(FIN)).get('/analytics/overview')).body.data;
    expect(r.kpis.openPos).toBeGreaterThanOrEqual(1);
    expect(r.supplierPerformance.length).toBeGreaterThan(0);
    expect(Object.keys(r.inventoryAging)).toEqual(['0-30', '31-60', '61-90', '90+']);
    expect(r.productionYield.overallPct).not.toBeNull();
    expect(r.downtime.totalMinutes).toBeGreaterThan(0);
    expect((await (await as(PLANNER)).post('/downtime', { workCenter: 'LINE-9', reason: 'power cut', minutes: 20 })).status).toBe(201);
  });
  it('runs maintenance jobs safely and keeps an audit trail', async () => {
    const item = await mkItem({ reorder: 1000 });
    await stockIn(item.id, await A(), 1);
    const fin = await as(FIN);
    const first = (await fin.post('/jobs/low-stock-scan/run')).body.data;
    expect(first.lowItems).toBeGreaterThanOrEqual(1);
    const again = (await fin.post('/jobs/low-stock-scan/run')).body.data;
    expect(again.queued).toBe(0); // the same alert is not sent twice in a day
    expect((await fin.post('/jobs/release-orphan-reservations/run')).status).toBe(200);
    const audit = (await fin.get('/audit?limit=5')).body.data;
    expect(audit.length).toBeGreaterThan(0);
    expect((await as(PROC2).then((p) => p.post('/jobs/low-stock-scan/run'))).status).toBe(403);
  });
});

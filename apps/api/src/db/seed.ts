/** Synthetic demo data (no real people, companies or addresses). All accounts use DEMO_PASSWORD. Stock is written through the
 *  same ledger-plus-balance rule the API uses, so the demo database passes the reconcile check from the first minute. */
import bcrypt from 'bcryptjs';
import { pool } from './pool.js';

export const DEMO_PASSWORD = 'Password123!';

export async function seed() {
  if ((await pool.query('SELECT count(*)::int AS n FROM users')).rows[0].n > 0) return;
  const hash = await bcrypt.hash(DEMO_PASSWORD, 10);
  const mk = async (email: string, name: string, role: string) =>
    (await pool.query(`INSERT INTO users (email, full_name, password_hash, role, mfa_enabled) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [email, name, hash, role, role === 'finance_officer'])).rows[0].id as string;
  const proc1 = await mk('proc1@supplysphere.test', 'Pooja Procurement', 'procurement_officer');
  const proc2 = await mk('proc2@supplysphere.test', 'Pavan Procurement', 'procurement_officer');
  const supUser1 = await mk('supplier1@supplysphere.test', 'Acme Metals Portal', 'supplier');
  const supUser2 = await mk('supplier2@supplysphere.test', 'Brightline Packaging Portal', 'supplier');
  const wh1 = await mk('wh1@supplysphere.test', 'Wasim Warehouse (WH-A)', 'warehouse_operator');
  const wh2 = await mk('wh2@supplysphere.test', 'Wendy Warehouse (WH-B)', 'warehouse_operator');
  const planner = await mk('planner1@supplysphere.test', 'Parth Planner', 'production_planner');
  const qi = await mk('qi1@supplysphere.test', 'Qadira Quality', 'quality_inspector');
  await mk('fin1@supplysphere.test', 'Fiona Finance', 'finance_officer');

  const q = async (sql: string, p: unknown[] = []) => (await pool.query(sql, p)).rows;
  const A = (await q(`INSERT INTO warehouses (code, name) VALUES ('WH-A','Main warehouse') RETURNING id`))[0].id as string;
  const B = (await q(`INSERT INTO warehouses (code, name, plant) VALUES ('WH-B','Finished goods store','Plant-2') RETURNING id`))[0].id as string;
  for (const [w, c] of [[A, 'R1-B1'], [A, 'R1-B2'], [B, 'F1-B1']]) await q('INSERT INTO bins (warehouse_id, code) VALUES ($1,$2)', [w, c]);
  await q('INSERT INTO user_warehouses VALUES ($1,$2), ($3,$4)', [wh1, A, wh2, B]);

  const s1 = (await q(`INSERT INTO suppliers (code, name, email, user_id) VALUES ('ACME','Acme Metals (synthetic)','orders@acme.test',$1) RETURNING id`, [supUser1]))[0].id as string;
  const s2 = (await q(`INSERT INTO suppliers (code, name, email, user_id) VALUES ('BRIGHT','Brightline Packaging (synthetic)','orders@brightline.test',$1) RETURNING id`, [supUser2]))[0].id as string;

  const item = async (sku: string, name: string, kind: string, unit: string, cost: number, rp: number, lead: number, inspect = false) =>
    (await q(`INSERT INTO items (sku, name, kind, base_unit, unit_cost, reorder_point, lead_time_days, inspect_on_receipt) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`, [sku, name, kind, unit, cost, rp, lead, inspect]))[0].id as string;
  const steel = await item('STEEL-ROD', 'Steel rod 12mm', 'raw', 'kg', 80, 200, 7, true);
  const alu = await item('ALU-SHEET', 'Aluminium sheet 2mm', 'raw', 'kg', 220, 100, 10, true);
  const bolt = await item('BOLT-M8', 'Bolt M8', 'raw', 'pcs', 2, 1000, 3);
  const paint = await item('PAINT-RED', 'Red paint', 'raw', 'l', 350, 20, 5);
  const box = await item('PACK-BOX', 'Packing box', 'raw', 'pcs', 18, 100, 4);
  const bracket = await item('BRACKET-A', 'Mounting bracket A', 'finished', 'pcs', 420, 20, 0);
  const frame = await item('FRAME-B', 'Support frame B', 'finished', 'pcs', 1350, 10, 0);

  const bom = async (itemId: string, out: number, lines: [string, number, string, number][]) => {
    const id = (await q(`INSERT INTO boms (item_id, version, status, output_qty, created_by) VALUES ($1,1,'active',$2,$3) RETURNING id`, [itemId, out, planner]))[0].id as string;
    for (const [c, qty, unit, scrap] of lines) await q('INSERT INTO bom_lines (bom_id, component_id, qty, unit, scrap_pct) VALUES ($1,$2,$3,$4,$5)', [id, c, qty, unit, scrap]);
    return id;
  };
  const bomBracket = await bom(bracket, 10, [[steel, 5, 'kg', 5], [bolt, 40, 'pcs', 0], [paint, 500, 'ml', 0], [box, 1, 'pcs', 0]]);
  await bom(frame, 1, [[alu, 4, 'kg', 8], [bolt, 12, 'pcs', 0], [paint, 0.3, 'l', 0], [box, 1, 'pcs', 0]]);

  const post = async (itemId: string, wh: string, batchId: string, qty: number, kind: string, ref: string | null, user: string, ageDays = 0) => {
    if (qty > 0) await q(`INSERT INTO stock_balances (item_id, warehouse_id, batch_id, qty) VALUES ($1,$2,$3,$4) ON CONFLICT (item_id, warehouse_id, batch_id) DO UPDATE SET qty = stock_balances.qty + EXCLUDED.qty`, [itemId, wh, batchId, qty]);
    else await q(`UPDATE stock_balances SET qty = qty + $4 WHERE item_id = $1 AND warehouse_id = $2 AND batch_id = $3`, [itemId, wh, batchId, qty]);
    await q(`INSERT INTO stock_ledger (item_id, warehouse_id, batch_id, qty_delta, kind, ref_type, ref_id, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8, now() - make_interval(days => $9))`, [itemId, wh, batchId, qty, kind, ref ? 'seed' : null, ref, user, ageDays]);
  };
  const batch = async (itemId: string, no: string, source: string, status: string, supplier: string | null, ageDays = 0, wo: string | null = null) =>
    (await q(`INSERT INTO batches (item_id, batch_no, source, supplier_id, quality_status, work_order_id, created_at) VALUES ($1,$2,$3,$4,$5,$6, now() - make_interval(days => $7)) RETURNING id`, [itemId, no, source, supplier, status, wo, ageDays]))[0].id as string;

  // Opening stock (released) in WH-A, some aged for the ageing report.
  const bSteel = await batch(steel, 'STL-2026-001', 'receipt', 'released', s1, 45);
  const bAlu = await batch(alu, 'ALU-2026-001', 'receipt', 'released', s1, 100);
  const bBolt = await batch(bolt, 'BLT-2026-001', 'receipt', 'released', s2, 20);
  const bPaint = await batch(paint, 'PNT-2026-001', 'receipt', 'released', s2, 10);
  const bBox = await batch(box, 'BOX-2026-001', 'receipt', 'released', s2, 5);
  await post(steel, A, bSteel, 600, 'opening', 'opening', proc1, 45);
  await post(alu, A, bAlu, 300, 'opening', 'opening', proc1, 100);
  await post(bolt, A, bBolt, 8000, 'opening', 'opening', proc1, 20);
  await post(paint, A, bPaint, 60, 'opening', 'opening', proc1, 10);
  await post(box, A, bBox, 500, 'opening', 'opening', proc1, 5);

  // A completed production run (traceability + yield): WO-1 made 95 brackets from steel/bolts/paint/boxes, then 40 were dispatched.
  const wo = (await q(`INSERT INTO work_orders (number, item_id, bom_id, qty, warehouse_id, status, created_by, started_at, completed_at, output_qty, created_at) VALUES ('WO-0001',$1,$2,100,$3,'completed',$4, now() - interval '12 days', now() - interval '11 days', 95, now() - interval '13 days') RETURNING id`, [bracket, bomBracket, A, planner]))[0].id as string;
  for (const [it, b, qty] of [[steel, bSteel, 52.5], [bolt, bBolt, 400], [paint, bPaint, 5], [box, bBox, 10]] as [string, string, number][]) {
    await q('INSERT INTO wo_consumptions (work_order_id, item_id, batch_id, warehouse_id, qty) VALUES ($1,$2,$3,$4,$5)', [wo, it, b, A, qty]);
    await post(it, A, b, -qty, 'issue', wo, wh1, 11);
  }
  const bOut = await batch(bracket, 'WO-0001-OUT', 'production', 'released', null, 11, wo);
  await q('UPDATE work_orders SET output_batch_id = $2 WHERE id = $1', [wo, bOut]);
  await post(bracket, A, bOut, 95, 'output', wo, wh1, 11);
  await q(`INSERT INTO inspections (batch_id, kind, status, inspector_id, decided_at) VALUES ($1,'final','passed',$2, now() - interval '10 days')`, [bOut, qi]);
  const d1 = (await q(`INSERT INTO dispatches (number, customer, warehouse_id, status, tracking_no, shipment_status, created_by, shipped_at, created_at) VALUES ('DSP-0001','Orion Fabrication (synthetic)',$1,'shipped','TRKDEMO000001','booked',$2, now() - interval '9 days' + interval '6 hours', now() - interval '9 days') RETURNING id`, [A, wh1]))[0].id as string;
  await q('INSERT INTO dispatch_lines (dispatch_id, item_id, qty) VALUES ($1,$2,40)', [d1, bracket]);
  await q('INSERT INTO dispatch_allocations (dispatch_id, item_id, batch_id, qty) VALUES ($1,$2,$3,40)', [d1, bracket, bOut]);
  await post(bracket, A, bOut, -40, 'dispatch', d1, wh1, 9);

  // Purchase orders: one approved and partly received (QC pending on steel), one awaiting approval, one draft.
  const poNo = async (n: string, sup: string, status: string, total: number, created: string, approved: string | null) =>
    (await q(`INSERT INTO purchase_orders (number, supplier_id, status, total, created_by, approved_by, approved_at, supplier_ref, created_at) VALUES ($1,$2,$3,$4,$5,$6, CASE WHEN $6::uuid IS NULL THEN NULL ELSE now() - interval '30 days' END, $7, now() - interval '31 days') RETURNING id`, [n, sup, status, total, created, approved, approved ? `SO-DEMO${n.slice(-4)}` : null]))[0].id as string;
  const po1 = await poNo('PO-0001', s1, 'partially_received', 48000, proc1, proc1);
  const l1 = (await q(`INSERT INTO po_lines (po_id, line_no, item_id, qty, unit, qty_base, unit_price, received_base, expected_date) VALUES ($1,1,$2,600,'kg',600,80,600, current_date - 40) RETURNING id`, [po1, steel]))[0].id as string;
  await q(`INSERT INTO po_lines (po_id, line_no, item_id, qty, unit, qty_base, unit_price, received_base, expected_date) VALUES ($1,2,$2,300,'kg',300,220,0, current_date + 5)`, [po1, alu]);
  const gr = (await q(`INSERT INTO goods_receipts (po_id, delivery_note, warehouse_id, received_by, created_at) VALUES ($1,'DN-ACME-100',$2,$3, now() - interval '45 days') RETURNING id`, [po1, A, wh1]))[0].id as string;
  await q('INSERT INTO goods_receipt_lines (receipt_id, po_line_id, item_id, qty_base, batch_id) VALUES ($1,$2,$3,600,$4)', [gr, l1, steel, bSteel]);
  const po2 = await poNo('PO-0002', s2, 'submitted', 150000, proc1, null);
  await q(`INSERT INTO po_lines (po_id, line_no, item_id, qty, unit, qty_base, unit_price) VALUES ($1,1,$2,5000,'pcs',5000,18), ($1,2,$3,30000,'pcs',30000,2)`, [po2, box, bolt]);
  const po3 = await poNo('PO-0003', s1, 'draft', 11000, proc2, null);
  await q(`INSERT INTO po_lines (po_id, line_no, item_id, qty, unit, qty_base, unit_price) VALUES ($1,1,$2,50,'kg',50,220)`, [po3, alu]);

  // A batch waiting for incoming inspection, a held batch, and some downtime.
  const bAlu2 = await batch(alu, 'ALU-2026-002', 'receipt', 'quarantine', s1, 1);
  await post(alu, A, bAlu2, 120, 'receipt', 'seed', wh1, 1);
  await q(`INSERT INTO inspections (batch_id, kind) VALUES ($1,'incoming')`, [bAlu2]);
  const bPaint2 = await batch(paint, 'PNT-2026-002', 'receipt', 'held', s2, 3);
  await q(`UPDATE batches SET hold_reason = 'Viscosity out of range, awaiting supplier report' WHERE id = $1`, [bPaint2]);
  await post(paint, A, bPaint2, 25, 'receipt', 'seed', wh1, 3);
  for (const [wc, r, m] of [['LINE-1', 'breakdown', 95], ['LINE-1', 'changeover', 30], ['LINE-2', 'material shortage', 45]] as const)
    await q('INSERT INTO downtime_events (work_center, reason, minutes, recorded_by) VALUES ($1,$2,$3,$4)', [wc, r, m, planner]);
  await q('SELECT 1 FROM suppliers WHERE id = $1', [s2]);
  void frame; void proc2;
}

// `node dist/db/seed.js` (the compose `migrate` service) runs the seed once; importing this file does not.
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  await seed();
  await pool.end();
  console.log('seed done');
}

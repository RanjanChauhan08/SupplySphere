import { describe, expect, it } from 'vitest';
import { can, permissionMatrix, ROLES, type Role } from '../../src/lib/permissions.js';
import { BATCH, canTransition, DISPATCH, PO, WORK_ORDER } from '../../src/lib/state.js';
import { explodeBom } from '../../src/modules/supply/production.js';
import { convert, r4, up4, type UnitMap } from '../../src/modules/supply/service.js';
import { parseCsv, SCAN_FORMAT } from '../../src/modules/supply/reporting.js';

const units: UnitMap = new Map([['kg', { dimension: 'mass', factor: 1 }], ['g', { dimension: 'mass', factor: 0.001 }], ['t', { dimension: 'mass', factor: 1000 }], ['l', { dimension: 'volume', factor: 1 }], ['ml', { dimension: 'volume', factor: 0.001 }], ['pcs', { dimension: 'count', factor: 1 }], ['dozen', { dimension: 'count', factor: 12 }]]);

describe('unit conversion', () => {
  it('converts within a dimension and refuses across dimensions', () => {
    expect(convert(units, 2500, 'g', 'kg')).toBe(2.5);
    expect(convert(units, 1.5, 't', 'kg')).toBe(1500);
    expect(convert(units, 500, 'ml', 'l')).toBe(0.5);
    expect(convert(units, 2, 'dozen', 'pcs')).toBe(24);
    expect(() => convert(units, 1, 'kg', 'l')).toThrow(/Cannot convert/);
    expect(() => convert(units, 1, 'kg', 'bogus')).toThrow(/Unknown unit/);
  });
  it('rounds to 4 decimals and always rounds requirements UP', () => {
    expect(r4(0.1 + 0.2)).toBe(0.3);
    expect(up4(1.00001)).toBe(1.0001);
    expect(up4(2)).toBe(2);
  });
});

describe('BOM explosion', () => {
  it('scales by quantity / output, adds scrap, rounds up', () => {
    const bom = { outputQty: 10, lines: [{ componentId: 'a', qtyBase: 5, scrapPct: 5 }, { componentId: 'b', qtyBase: 0.5, scrapPct: 0 }] };
    expect(explodeBom(bom, 100)).toEqual([{ componentId: 'a', required: 52.5 }, { componentId: 'b', required: 5 }]);
    expect(explodeBom(bom, 1)[0].required).toBe(0.525);
    expect(explodeBom({ outputQty: 3, lines: [{ componentId: 'c', qtyBase: 1, scrapPct: 0 }] }, 1)[0].required).toBe(0.3334); // 1/3 rounded UP
  });
});

describe('state machines', () => {
  it('only allows the documented moves', () => {
    expect(canTransition(PO, 'draft', 'approved')).toBe(false);
    expect(canTransition(PO, 'approved', 'received')).toBe(true);
    expect(canTransition(WORK_ORDER, 'in_progress', 'cancelled')).toBe(false);
    expect(canTransition(BATCH, 'quarantine', 'held')).toBe(false);
    expect(canTransition(BATCH, 'held', 'released')).toBe(true);
    expect(canTransition(DISPATCH, 'shipped', 'cancelled')).toBe(false);
  });
});

describe('permissions', () => {
  const allow = (r: Role) => Object.keys(permissionMatrix()).filter((p) => can(r, p as never));
  it('keeps each role to its job', () => {
    expect(can('supplier', 'po:read')).toBe(true);
    expect(can('supplier', 'inventory:read')).toBe(false);
    expect(can('warehouse_operator', 'po:manage')).toBe(false);
    expect(can('procurement_officer', 'receipts:create')).toBe(false);
    expect(can('quality_inspector', 'quality:decide')).toBe(true);
    expect(can('production_planner', 'quality:decide')).toBe(false);
    expect(can('finance_officer', 'adjustments:approve')).toBe(true);
    expect(can('warehouse_operator', 'adjustments:approve')).toBe(false);
  });
  it('gives every role at least one permission and nobody everything', () => {
    for (const r of ROLES) expect(allow(r).length).toBeGreaterThan(0);
    for (const r of ROLES) expect(allow(r).length).toBeLessThan(Object.keys(permissionMatrix()).length);
  });
});

describe('scan codes and CSV', () => {
  it('recognises label formats', () => {
    expect(SCAN_FORMAT.test('ITEM:STEEL-ROD')).toBe(true);
    expect(SCAN_FORMAT.test('BATCH:STEEL-ROD:STL-2026-001')).toBe(true);
    expect(SCAN_FORMAT.test('DROP TABLE')).toBe(false);
    expect(SCAN_FORMAT.test('ITEM:../etc')).toBe(false);
  });
  it('parses quotes, escaped quotes and CRLF', () => {
    expect(parseCsv('a,b\r\n"x, y","say ""hi"""\r\n')).toEqual([['a', 'b'], ['x, y', 'say "hi"']]);
  });
});

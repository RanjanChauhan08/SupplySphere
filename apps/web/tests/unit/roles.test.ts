import { describe, expect, it } from 'vitest';
import { PAGES, ROLES, canAccess, homeFor } from '@/lib/auth/roles';
import { navFor } from '@/lib/navigation';
import { completeSchema, receiptLineSchema, reasonSchema } from '@/lib/validation/schemas';

describe('role navigation', () => {
  it('every role has a home it can actually open (no redirect loop)', () => {
    for (const r of ROLES) expect(canAccess(r, homeFor(r))).toBe(true);
  });
  it('keeps each role on its own pages', () => {
    expect(canAccess('supplier', '/inventory')).toBe(false);
    expect(canAccess('supplier', '/purchasing')).toBe(false);
    expect(canAccess('warehouse_operator', '/purchasing')).toBe(false);
    expect(canAccess('procurement_officer', '/quality')).toBe(false);
    expect(canAccess('quality_inspector', '/audit')).toBe(false);
    expect(canAccess('finance_officer', '/audit')).toBe(true);
    expect(canAccess('production_planner', '/production/anything')).toBe(true);
  });
  it('lists every page for at least one role and builds a menu per role', () => {
    for (const p of PAGES) expect(p.roles.length).toBeGreaterThan(0);
    expect(navFor('supplier').map((n) => n.href)).toEqual(['/supplier-portal']);
    expect(navFor('warehouse_operator').map((n) => n.href)).toContain('/scan');
  });
});
describe('form schemas', () => {
  it('validates receipt lines, completion and reasons', () => {
    expect(receiptLineSchema.safeParse({ qty: '0', unit: 'kg', deliveryNote: 'DN-1' }).success).toBe(false);
    expect(receiptLineSchema.safeParse({ qty: '12.5', unit: 'kg', deliveryNote: 'DN-1' }).success).toBe(true);
    expect(receiptLineSchema.safeParse({ qty: '5', unit: 'kg', deliveryNote: ' ' }).success).toBe(false);
    expect(completeSchema.safeParse({ outputQty: 'abc' }).success).toBe(false);
    expect(reasonSchema.safeParse({ reason: 'ab' }).success).toBe(false);
  });
});

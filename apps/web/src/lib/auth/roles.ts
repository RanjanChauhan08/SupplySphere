export const ROLES = ['procurement_officer', 'supplier', 'warehouse_operator', 'production_planner', 'quality_inspector', 'finance_officer'] as const;
export type Role = (typeof ROLES)[number];
export const isRole = (v: unknown): v is Role => typeof v === 'string' && (ROLES as readonly string[]).includes(v);
export const ROLE_LABELS: Record<Role, string> = {
  procurement_officer: 'Procurement officer', supplier: 'Supplier', warehouse_operator: 'Warehouse operator',
  production_planner: 'Production planner', quality_inspector: 'Quality inspector', finance_officer: 'Finance officer',
};
/** Where each role lands after sign-in (never one shared page: that caused the old redirect loop). */
export const homeFor = (role: Role): string =>
  ({ procurement_officer: '/purchasing', supplier: '/supplier-portal', warehouse_operator: '/inventory', production_planner: '/production', quality_inspector: '/quality', finance_officer: '/dashboard' })[role];

/** Pages and the roles that may open them. The API enforces the same rules on every call. */
const P = 'procurement_officer', S = 'supplier', W = 'warehouse_operator', L = 'production_planner', Q = 'quality_inspector', F = 'finance_officer';
export const PAGES: { href: string; label: string; roles: Role[]; nav?: boolean }[] = [
  { href: '/dashboard', label: 'Dashboard', roles: [L, P, F] },
  { href: '/purchasing', label: 'Purchasing', roles: [P, F] },
  { href: '/supplier-portal', label: 'My orders', roles: [S] },
  { href: '/inventory', label: 'Inventory', roles: [W, L, P, F, Q] },
  { href: '/production', label: 'Production', roles: [L, W, Q, F] },
  { href: '/quality', label: 'Quality', roles: [Q, W, L, F] },
  { href: '/dispatch', label: 'Dispatch', roles: [W, L, F, P] },
  { href: '/scan', label: 'Scan', roles: [W, Q, L] },
  { href: '/audit', label: 'Audit trail', roles: [F] },
];
const matches = (p: string, prefix: string) => p === prefix || p.startsWith(`${prefix}/`);
export const isProtectedPath = (p: string) => PAGES.some((x) => matches(p, x.href));
export const canAccess = (role: Role, p: string) => {
  const page = PAGES.find((x) => matches(p, x.href));
  return !page || page.roles.includes(role);
};

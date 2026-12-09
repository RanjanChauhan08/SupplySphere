/** Role-based access (least privilege). Record-level rules (a supplier sees only its own orders; a warehouse operator works only in
 *  assigned warehouses) live in the services and use the same 404-not-403 convention for foreign records. */
export const ROLES = ['procurement_officer', 'supplier', 'warehouse_operator', 'production_planner', 'quality_inspector', 'finance_officer'] as const;
export type Role = (typeof ROLES)[number];

const PROC = 'procurement_officer', SUP = 'supplier', WH = 'warehouse_operator', PLAN = 'production_planner', QI = 'quality_inspector', FIN = 'finance_officer';
const PERMISSIONS = {
  'items:read': [PROC, WH, PLAN, QI, FIN],
  'items:manage': [PROC],
  'suppliers:read': [PROC, PLAN, FIN],
  'suppliers:manage': [PROC],
  'po:read': [PROC, SUP, WH, PLAN, FIN],
  'po:manage': [PROC],
  'po:approve': [PROC, FIN],
  'po:acknowledge': [SUP],
  'receipts:read': [PROC, WH, QI, FIN],
  'receipts:create': [WH],
  'inventory:read': [PROC, WH, PLAN, QI, FIN],
  'adjustments:request': [WH],
  'adjustments:approve': [FIN],
  'bom:read': [PLAN, QI, FIN, WH],
  'bom:manage': [PLAN],
  'wo:read': [PLAN, WH, QI, FIN],
  'wo:manage': [PLAN],
  'wo:execute': [WH, PLAN],
  'quality:read': [QI, WH, PLAN, FIN],
  'quality:decide': [QI],
  'dispatch:read': [WH, PLAN, FIN, PROC],
  'dispatch:manage': [WH, PLAN],
  'dispatch:ship': [WH],
  'planning:read': [PLAN, PROC, FIN],
  'analytics:read': [PLAN, PROC, FIN, QI],
  'downtime:record': [PLAN, WH],
  'scan:use': [WH, QI, PLAN],
  'data:import': [PROC],
  'data:export': [PROC, FIN, WH],
  'audit:read': [FIN],
  'jobs:run': [FIN],
} as const satisfies Record<string, readonly Role[]>;

export type Permission = keyof typeof PERMISSIONS;
export const can = (role: Role, permission: Permission): boolean => (PERMISSIONS[permission] as readonly Role[]).includes(role);
export const permissionsFor = (role: Role) => (Object.keys(PERMISSIONS) as Permission[]).filter((p) => can(role, p));
export const permissionMatrix = () => PERMISSIONS;

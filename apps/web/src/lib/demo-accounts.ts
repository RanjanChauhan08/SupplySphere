/** Synthetic demo accounts (shown on the login page only when SHOW_DEMO_ACCOUNTS=true). */
export const DEMO_ACCOUNTS = [
  { email: 'proc1@supplysphere.test', role: 'Procurement officer (Pooja)' },
  { email: 'supplier1@supplysphere.test', role: 'Supplier: Acme Metals' },
  { email: 'wh1@supplysphere.test', role: 'Warehouse operator, WH-A (Wasim)' },
  { email: 'wh2@supplysphere.test', role: 'Warehouse operator, WH-B (Wendy)' },
  { email: 'planner1@supplysphere.test', role: 'Production planner (Parth)' },
  { email: 'qi1@supplysphere.test', role: 'Quality inspector (Qadira)' },
  { email: 'fin1@supplysphere.test', role: 'Finance officer (Fiona, MFA)' },
] as const;
export const DEMO_PASSWORD = 'Password123!';

export type Tone = 'gray' | 'blue' | 'amber' | 'green' | 'red' | 'indigo';

/** Money is integer paise everywhere; this is the only place it becomes rupees. */
export const inr = (cents: number | string | null | undefined) =>
  cents === null || cents === undefined
    ? '—'
    : `₹${(Number(cents) / 100).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  return new Date(value).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}
export function formatDate(value: string | null | undefined): string {
  if (!value) return '—';
  return new Date(`${value.slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
}
export const today = () => new Date().toISOString().slice(0, 10);
export const addDays = (d: string, n: number) => new Date(new Date(`${d}T00:00:00Z`).getTime() + n * 86_400_000).toISOString().slice(0, 10);
export const label = (s: string | null | undefined) => (s ?? '').replace(/_/g, ' ').replace(/^\w/, (c) => c.toUpperCase());
export const attrs = (a: Record<string, string> | null | undefined) =>
  Object.entries(a ?? {})
    .map(([k, v]) => `${label(k)}: ${v}`)
    .join(' · ');

const BASE_TONE: Record<string, Tone> = {
  pending_payment: 'amber',
  paid: 'blue',
  completed: 'green',
  cancelled: 'gray',
  awaiting_payment: 'amber',
  to_fulfil: 'indigo',
  partially_shipped: 'amber',
  shipped: 'blue',
  delivered: 'green',
  label_pending: 'gray',
  label_created: 'blue',
  in_transit: 'indigo',
  out_for_delivery: 'indigo',
  exception: 'red',
  requested: 'amber',
  approved: 'green',
  rejected: 'red',
  received: 'indigo',
  refunded: 'green',
  closed: 'gray',
  pending: 'amber',
  suspended: 'red',
  draft: 'gray',
  active: 'green',
  archived: 'gray',
  succeeded: 'green',
  failed: 'red',
  requires_payment: 'amber',
  processing: 'indigo',
  open: 'blue',
  waiting_customer: 'amber',
  escalated: 'red',
  resolved: 'green',
  published: 'green',
  hidden: 'gray',
  queued: 'blue',
  applied: 'green',
  ignored: 'gray',
  sent: 'green',
};

/** Money arrives from the API as an exact decimal string in rupees with two decimal places. */
export const money = (amount: number | string | null | undefined, currency = 'INR') =>
  amount === null || amount === undefined ? '—' : new Intl.NumberFormat('en-IN', { style: 'currency', currency }).format(Number(amount));

export const STATUS_TONE: Record<string, Tone> = {
  ...BASE_TONE,
  pending_signature: 'amber', ended: 'gray', terminated: 'red', due: 'blue', partial: 'amber', overdue: 'red', void: 'gray', mismatch: 'red',
  submitted: 'blue', converted: 'green', withdrawn: 'gray', new: 'blue', responded: 'green', confirmed: 'green', assigned: 'indigo', in_progress: 'indigo', held: 'blue', settled: 'green',
  urgent: 'red', normal: 'gray', low: 'gray',
};

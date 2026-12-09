'use client';
import { label } from '@/lib/format';
type Row = Record<string, unknown>;
const show = (v: unknown) => (v === null || v === undefined ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v));
/** Generic table for a list of flat objects (analytics and planning results). */
export function ObjTable({ rows, empty = 'Nothing to show' }: { rows: Row[] | undefined; empty?: string }) {
  if (!rows?.length) return <p className="text-sm text-slate-500">{empty}</p>;
  const keys = Object.keys(rows[0]!).filter((k) => !/Id$/.test(k));
  return (
    <div className="overflow-x-auto"><table className="min-w-full text-left text-sm">
      <thead><tr>{keys.map((k) => <th key={k} className="px-2 py-1 font-medium text-slate-600">{label(k.replace(/([A-Z])/g, ' $1').toLowerCase())}</th>)}</tr></thead>
      <tbody>{rows.map((r, i) => <tr key={i} className="border-t border-slate-100">{keys.map((k) => <td key={k} className="px-2 py-1">{show(r[k])}</td>)}</tr>)}</tbody>
    </table></div>
  );
}

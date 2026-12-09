'use client';
import { useState } from 'react';
import { PageHeader } from '@/components/layout/PageHeader';
import { useSession } from '@/components/providers/SessionContext';
import { StatusBadge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { Btn } from '@/components/ui/kit';
import { ErrorLine, ListPage } from '@/components/ui/ListPage';
import { ObjTable } from '@/components/ui/Json';
import { useAction } from '@/lib/queries';
import { completeSchema } from '@/lib/validation/schemas';

interface Wo { id: string; number: string; status: string; qty: number; outputQty: number | null; sku: string; warehouse: string; dueDate: string | null }
interface Mrp { shortages: Record<string, unknown>[]; purchaseSuggestions: Record<string, unknown>[]; plannedProduction: Record<string, unknown>[]; notes: string[]; assumptions: string[] }
function WoActions({ w }: { w: Wo }) {
  const { role } = useSession();
  const m = useAction('POST'), [out, setOut] = useState(String(w.qty)), [err, setErr] = useState<string | null>(null);
  const p = (a: string, body?: unknown) => m.mutate({ path: `work-orders/${w.id}/${a}`, body });
  return (
    <span className="flex flex-wrap items-center gap-2">
      {role === 'production_planner' && w.status === 'planned' && <Btn onClick={() => p('release')}>Release</Btn>}
      {['planned', 'released'].includes(w.status) && role === 'production_planner' && <Btn tone="danger" onClick={() => p('cancel')}>Cancel</Btn>}
      {w.status === 'released' && ['production_planner', 'warehouse_operator'].includes(role) && <Btn onClick={() => p('start')}>Start</Btn>}
      {w.status === 'in_progress' && ['production_planner', 'warehouse_operator'].includes(role) && (
        <>
          <input aria-label="Output quantity" className="w-24 rounded border px-2 py-1 text-sm" value={out} onChange={(e) => setOut(e.target.value)} />
          <Btn onClick={() => { const r = completeSchema.safeParse({ outputQty: out }); if (!r.success) return setErr(r.error.issues[0]?.message ?? 'Invalid'); setErr(null); p('complete', r.data); }}>Complete</Btn>
        </>
      )}
      {err && <span role="alert" className="text-sm text-red-700">{err}</span>}<ErrorLine error={m.error} />
    </span>
  );
}
function Planning() {
  const run = useAction<unknown, Mrp>('POST');
  const d = run.data?.data;
  return (
    <Card title="Material requirements planning (14-day horizon)">
      <Btn onClick={() => run.mutate({ path: 'planning/mrp', body: { horizonDays: 14, capacityUnitsPerDay: 0 } })} disabled={run.isPending}>Run MRP</Btn><ErrorLine error={run.error} />
      {d && (
        <div className="mt-3 space-y-3">
          <p className="text-sm font-medium">Shortages</p><ObjTable rows={d.shortages} empty="No shortages" />
          <p className="text-sm font-medium">Purchase suggestions</p><ObjTable rows={d.purchaseSuggestions} empty="None" />
          <ul className="list-disc pl-5 text-xs text-slate-600">{[...d.notes, ...d.assumptions].map((n) => <li key={n}>{n}</li>)}</ul>
        </div>
      )}
    </Card>
  );
}
export default function Production() {
  const { role } = useSession();
  return (
    <>
      <PageHeader title="Production" description="Releasing a work order reserves all of its materials or none. Starting it consumes the oldest released batches first." />
      {['production_planner', 'finance_officer'].includes(role) && <Planning />}
      <div className="mt-6" />
      <ListPage<Wo> title="Work orders" path="work-orders" empty="No work orders"
        columns={[{ head: 'Number', cell: (w) => w.number }, { head: 'Product', cell: (w) => w.sku }, { head: 'Qty', cell: (w) => w.qty }, { head: 'Output', cell: (w) => w.outputQty ?? '—' }, { head: 'Warehouse', cell: (w) => w.warehouse }, { head: 'Status', cell: (w) => <StatusBadge status={w.status} /> }, { head: '', cell: (w) => <WoActions w={w} /> }]} />
      <div className="mt-8" />
      <ListPage<{ id: string; sku: string; version: number; status: string; components: number }> title="Bills of material" path="boms" empty="No BOMs"
        columns={[{ head: 'Product', cell: (b) => b.sku }, { head: 'Version', cell: (b) => b.version }, { head: 'Components', cell: (b) => b.components }, { head: 'Status', cell: (b) => <StatusBadge status={b.status} /> }]} />
    </>
  );
}

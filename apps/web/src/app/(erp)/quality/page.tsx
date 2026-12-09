'use client';
import { useState } from 'react';
import { PageHeader } from '@/components/layout/PageHeader';
import { useSession } from '@/components/providers/SessionContext';
import { StatusBadge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { useData } from '@/lib/queries';
import { Btn } from '@/components/ui/kit';
import { ErrorLine, ListPage } from '@/components/ui/ListPage';
import { ObjTable } from '@/components/ui/Json';
import { useAction } from '@/lib/queries';

interface Insp { id: string; kind: string; status: string; batchNo: string; sku: string }
interface Batch { id: string; batchNo: string; sku: string; qualityStatus: string; qty: number; holdReason: string | null }
function InspActions({ i }: { i: Insp }) {
  const { role } = useSession();
  const m = useAction('POST');
  if (i.status !== 'pending' || role !== 'quality_inspector') return null;
  return <span className="flex gap-2"><Btn onClick={() => m.mutate({ path: `inspections/${i.id}/decision`, body: { result: 'passed' } })}>Pass</Btn><Btn tone="danger" onClick={() => m.mutate({ path: `inspections/${i.id}/decision`, body: { result: 'failed' } })}>Fail</Btn><ErrorLine error={m.error} /></span>;
}
function BatchActions({ b }: { b: Batch }) {
  const { role } = useSession();
  const m = useAction('POST');
  if (role !== 'quality_inspector') return null;
  const p = (a: string, body?: unknown) => m.mutate({ path: `batches/${b.id}/${a}`, body });
  const reason = () => window.prompt('Reason (required)')?.trim();
  return (
    <span className="flex flex-wrap gap-2">
      {b.qualityStatus === 'released' && <Btn tone="plain" onClick={() => { const r = reason(); if (r) p('hold', { reason: r }); }}>Hold</Btn>}
      {b.qualityStatus === 'held' && <Btn onClick={() => p('release')}>Release</Btn>}
      {b.qualityStatus === 'held' && <Btn tone="danger" onClick={() => { const r = reason(); if (r) p('reject', { reason: r }); }}>Reject</Btn>}
      <ErrorLine error={m.error} />
    </span>
  );
}
function Trace() {
  const [id, setId] = useState('');
  const t = useData<Record<string, Record<string, unknown>[]>>(id ? `batches/${id}/trace` : null);
  return (
    <Card title="Batch traceability">
      <label className="text-sm">Batch id <input className="ml-2 w-80 rounded border px-2 py-1 text-sm" value={id} onChange={(e) => setId(e.target.value.trim())} placeholder="paste a batch id from the table below" /></label>
      {t.error ? <ErrorLine error={t.error} /> : t.data && Object.entries(t.data).filter(([, v]) => Array.isArray(v)).map(([k, v]) => <div key={k} className="mt-2"><p className="text-xs font-medium uppercase text-slate-500">{k}</p><ObjTable rows={v} empty="None" /></div>)}
    </Card>
  );
}
export default function Quality() {
  return (
    <>
      <PageHeader title="Quality" description="Only released batches can be issued to production or dispatched." />
      <ListPage<Insp> title="Inspections" path="inspections" empty="No inspections"
        columns={[{ head: 'Batch', cell: (i) => `${i.sku} / ${i.batchNo}` }, { head: 'Kind', cell: (i) => i.kind }, { head: 'Status', cell: (i) => <StatusBadge status={i.status} /> }, { head: '', cell: (i) => <InspActions i={i} /> }]} />
      <div className="mt-8" /><Trace /><div className="mt-4" />
      <ListPage<Batch> title="Batches" path="batches" empty="No batches"
        columns={[{ head: 'Batch id', cell: (b) => <code className="text-xs">{b.id}</code> }, { head: 'SKU', cell: (b) => b.sku }, { head: 'Batch', cell: (b) => b.batchNo }, { head: 'Qty', cell: (b) => b.qty }, { head: 'Status', cell: (b) => <StatusBadge status={b.qualityStatus} /> }, { head: 'Hold reason', cell: (b) => b.holdReason ?? '' }, { head: '', cell: (b) => <BatchActions b={b} /> }]} />
    </>
  );
}

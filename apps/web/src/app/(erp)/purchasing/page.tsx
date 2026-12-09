'use client';
import { useState, type FormEvent } from 'react';
import { PageHeader } from '@/components/layout/PageHeader';
import { StatusBadge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { Btn, SelectField, TextField } from '@/components/ui/kit';
import { ErrorLine, ListPage } from '@/components/ui/ListPage';
import { money } from '@/lib/format';
import { useAction, useData } from '@/lib/queries';

interface Po { id: string; number: string; status: string; total: number; supplierName: string; supplierAckAt: string | null }
interface Named { id: string; name: string; sku?: string; code?: string; baseUnit?: string }
const act = (id: string, a: string) => ({ path: `purchase-orders/${id}/${a}` });

function PoActions({ p }: { p: Po }) {
  const m = useAction('POST');
  return (
    <span className="flex flex-wrap gap-2">
      {p.status === 'draft' && <Btn onClick={() => m.mutate(act(p.id, 'submit'))}>Submit</Btn>}
      {p.status === 'submitted' && <Btn onClick={() => m.mutate(act(p.id, 'approve'))}>Approve</Btn>}
      {['draft', 'submitted', 'approved'].includes(p.status) && <Btn tone="danger" onClick={() => m.mutate(act(p.id, 'cancel'))}>Cancel</Btn>}
      {p.status === 'approved' && <Btn tone="plain" onClick={() => m.mutate(act(p.id, 'notify-supplier'))}>Notify supplier</Btn>}
      {p.status === 'partially_received' && <Btn tone="plain" onClick={() => m.mutate(act(p.id, 'close'))}>Close short</Btn>}
      <ErrorLine error={m.error} />
    </span>
  );
}
function NewPo() {
  const sup = useData<Named[]>('suppliers?limit=100'), items = useData<Named[]>('items?limit=100');
  const create = useAction('POST', { idempotent: true });
  const [err, setErr] = useState<string | null>(null);
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = Object.fromEntries(new FormData(e.currentTarget)) as Record<string, string>;
    const item = items.data?.find((i) => i.id === f.itemId);
    if (!f.supplierId || !item || !(Number(f.qty) > 0) || !(Number(f.unitPrice) >= 0)) return setErr('Choose a supplier and item, and enter a quantity and price.');
    setErr(null);
    create.mutate({ path: 'purchase-orders', body: { supplierId: f.supplierId, lines: [{ itemId: f.itemId, qty: Number(f.qty), unit: item.baseUnit ?? 'kg', unitPrice: Number(f.unitPrice) }] } });
  };
  return (
    <Card title="New purchase order">
      <form onSubmit={submit} className="grid gap-3 md:grid-cols-5" noValidate>
        <SelectField id="supplierId" name="supplierId" label="Supplier"><option value="">Choose…</option>{sup.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</SelectField>
        <SelectField id="itemId" name="itemId" label="Item"><option value="">Choose…</option>{items.data?.map((i) => <option key={i.id} value={i.id}>{i.sku}</option>)}</SelectField>
        <TextField id="qty" name="qty" label="Quantity" inputMode="decimal" /><TextField id="unitPrice" name="unitPrice" label="Unit price" inputMode="decimal" />
        <div className="self-end"><Btn type="submit" disabled={create.isPending}>Create draft</Btn></div>
      </form>
      {err && <p role="alert" className="mt-2 text-sm text-red-700">{err}</p>}<ErrorLine error={create.error} />
    </Card>
  );
}
export default function Purchasing() {
  return (
    <>
      <PageHeader title="Purchasing" description="Orders above the approval limit can only be approved by finance." />
      <NewPo />
      <div className="mt-6" />
      <ListPage<Po> title="Purchase orders" path="purchase-orders" empty="No purchase orders"
        columns={[{ head: 'Number', cell: (p) => p.number }, { head: 'Supplier', cell: (p) => p.supplierName }, { head: 'Total', cell: (p) => money(p.total) }, { head: 'Status', cell: (p) => <StatusBadge status={p.status} /> }, { head: '', cell: (p) => <PoActions p={p} /> }]} />
      <div className="mt-8" />
      <ListPage<{ id: string; code: string; name: string; status: string }> title="Suppliers" path="suppliers" empty="No suppliers"
        columns={[{ head: 'Code', cell: (s) => s.code }, { head: 'Name', cell: (s) => s.name }, { head: 'Status', cell: (s) => <StatusBadge status={s.status} /> }]} />
    </>
  );
}

'use client';
import { Fragment } from 'react';
import { PageHeader } from '@/components/layout/PageHeader';
import { useSession } from '@/components/providers/SessionContext';
import { StatusBadge } from '@/components/ui/Badge';
import { Card } from '@/components/ui/Card';
import { DataTable } from '@/components/ui/DataTable';
import { Btn } from '@/components/ui/kit';
import { ErrorLine, ListPage } from '@/components/ui/ListPage';
import { useAction, useData } from '@/lib/queries';

interface S { itemId: string; sku: string; name: string; warehouse: string; onHand: number; released: number; reserved: number; available: number; baseUnit: string }
interface Adj { id: string; sku: string; warehouse: string; qtyDelta: number; reason: string; status: string }
function Decide({ a }: { a: Adj }) {
  const m = useAction('POST');
  if (a.status !== 'pending') return null;
  return <span className="flex gap-2"><Btn onClick={() => m.mutate({ path: `stock-adjustments/${a.id}/approve` })}>Approve</Btn><Btn tone="danger" onClick={() => m.mutate({ path: `stock-adjustments/${a.id}/reject` })}>Reject</Btn><ErrorLine error={m.error} /></span>;
}
export default function Inventory() {
  const { role } = useSession();
  const stock = useData<S[]>('stock', { refetchInterval: 20_000 });
  const rec = useData<{ consistent: boolean; mismatches: unknown[] }>('stock/reconcile');
  return (
    <>
      <PageHeader title="Inventory" description="Available = released on-hand minus active reservations. Every change goes through the append-only ledger." />
      <Card title="Ledger check">{rec.data ? (rec.data.consistent ? <p className="text-sm text-green-700">Balances equal the sum of the ledger.</p> : <p role="alert" className="text-sm text-red-700">{rec.data.mismatches.length} mismatch(es): see the incident runbook.</p>) : <p className="text-sm">Checking…</p>}</Card>
      <div className="mt-4" />
      <DataTable caption="Stock" query={{ isLoading: stock.isLoading, error: stock.error, data: stock.data }} rowKey={(s) => `${s.itemId}-${s.warehouse}`} empty="No stock"
        columns={[{ head: 'SKU', cell: (s) => s.sku }, { head: 'Warehouse', cell: (s) => s.warehouse }, { head: 'On hand', cell: (s) => s.onHand }, { head: 'Reserved', cell: (s) => s.reserved }, { head: 'Available', cell: (s) => s.available }]} />
      <div className="mt-8" />
      <ListPage<{ id: string; deliveryNote: string; poNumber: string; warehouse: string; lines: number }> title="Goods receipts" path="goods-receipts" empty="No receipts"
        columns={[{ head: 'Delivery note', cell: (r) => r.deliveryNote }, { head: 'PO', cell: (r) => r.poNumber }, { head: 'Warehouse', cell: (r) => r.warehouse }, { head: 'Lines', cell: (r) => r.lines }]} />
      <Fragment>
        <div className="mt-8" />
        <ListPage<Adj> title="Stock adjustments" description="Large adjustments wait for a finance officer; nobody can approve their own." path="stock-adjustments" empty="No adjustments"
          columns={[{ head: 'SKU', cell: (a) => a.sku }, { head: 'Warehouse', cell: (a) => a.warehouse }, { head: 'Change', cell: (a) => a.qtyDelta }, { head: 'Reason', cell: (a) => a.reason }, { head: 'Status', cell: (a) => <StatusBadge status={a.status} /> }, { head: '', cell: (a) => (role === 'finance_officer' ? <Decide a={a} /> : null) }]} />
      </Fragment>
    </>
  );
}

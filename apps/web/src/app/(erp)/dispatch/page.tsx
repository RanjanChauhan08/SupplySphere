'use client';
import { PageHeader } from '@/components/layout/PageHeader';
import { useSession } from '@/components/providers/SessionContext';
import { StatusBadge } from '@/components/ui/Badge';
import { Btn } from '@/components/ui/kit';
import { ErrorLine, ListPage } from '@/components/ui/ListPage';
import { useAction } from '@/lib/queries';

interface D { id: string; number: string; customer: string; status: string; carrier: string | null; shipmentStatus: string | null; trackingNo: string | null; warehouse: string }
function Actions({ d }: { d: D }) {
  const { role } = useSession();
  const m = useAction('POST');
  if (role !== 'warehouse_operator') return null;
  const p = (a: string) => m.mutate({ path: `dispatches/${d.id}/${a}` });
  return (
    <span className="flex gap-2">
      {d.status === 'draft' && <Btn onClick={() => p('ready')}>Mark ready</Btn>}
      {d.status === 'ready' && <Btn onClick={() => p('ship')}>Ship</Btn>}
      {['draft', 'ready'].includes(d.status) && <Btn tone="danger" onClick={() => p('cancel')}>Cancel</Btn>}
      <ErrorLine error={m.error} />
    </span>
  );
}
export default function Dispatch() {
  return (
    <>
      <PageHeader title="Dispatch" description="Shipping takes the oldest released batches first. If the carrier is down the shipment stays pending and is retried; stock is not affected." />
      <ListPage<D> title="Dispatches" path="dispatches" empty="No dispatches"
        columns={[{ head: 'Number', cell: (d) => d.number }, { head: 'Customer', cell: (d) => d.customer }, { head: 'Warehouse', cell: (d) => d.warehouse }, { head: 'Status', cell: (d) => <StatusBadge status={d.status} /> }, { head: 'Carrier booking', cell: (d) => (d.shipmentStatus ? `${d.shipmentStatus}${d.trackingNo ? ` · ${d.trackingNo}` : ''}` : '—') }, { head: '', cell: (d) => <Actions d={d} /> }]} />
    </>
  );
}

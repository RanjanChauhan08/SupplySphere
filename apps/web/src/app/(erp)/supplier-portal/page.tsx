'use client';
import { PageHeader } from '@/components/layout/PageHeader';
import { StatusBadge } from '@/components/ui/Badge';
import { Btn } from '@/components/ui/kit';
import { ErrorLine, ListPage } from '@/components/ui/ListPage';
import { money } from '@/lib/format';
import { useAction } from '@/lib/queries';

interface Po { id: string; number: string; status: string; total: number; supplierAckAt: string | null }
function Ack({ p }: { p: Po }) {
  const m = useAction('POST');
  if (p.supplierAckAt) return <span className="text-sm text-green-700">Acknowledged</span>;
  if (!['approved', 'partially_received'].includes(p.status)) return null;
  return <span><Btn onClick={() => m.mutate({ path: `purchase-orders/${p.id}/acknowledge`, body: {} })}>Acknowledge</Btn><ErrorLine error={m.error} /></span>;
}
export default function SupplierPortal() {
  return (
    <>
      <PageHeader title="My orders" description="You only see purchase orders addressed to your company." />
      <ListPage<Po> title="Purchase orders" path="purchase-orders" empty="No orders yet"
        columns={[{ head: 'Number', cell: (p) => p.number }, { head: 'Total', cell: (p) => money(p.total) }, { head: 'Status', cell: (p) => <StatusBadge status={p.status} /> }, { head: '', cell: (p) => <Ack p={p} /> }]} />
    </>
  );
}

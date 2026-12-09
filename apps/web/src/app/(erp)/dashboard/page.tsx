'use client';
import { PageHeader } from '@/components/layout/PageHeader';
import { Card } from '@/components/ui/Card';
import { Stat } from '@/components/ui/kit';
import { ObjTable } from '@/components/ui/Json';
import { QueryView } from '@/components/ui/QueryState';
import { money } from '@/lib/format';
import { useData } from '@/lib/queries';

interface A {
  kpis: Record<string, number>; supplierPerformance: Record<string, unknown>[]; inventoryAging: Record<string, { qty: number; value: number; batches: number }>;
  productionYield: { overallPct: number | null; bySku: Record<string, unknown>[] }; orderFulfilment: { fillRatePct: number | null; avgHoursToShip: number | null };
  downtime: { byWorkCenter: Record<string, unknown>[]; byReason: Record<string, unknown>[] };
}
export default function Dashboard() {
  const q = useData<A>('analytics/overview', { refetchInterval: 30_000 });
  return (
    <>
      <PageHeader title="Operations dashboard" description="KPIs from the database; supplier, ageing, yield and downtime figures come from the Python analytics service." />
      <QueryView query={q}>
        {(a) => (
          <>
            <div className="grid gap-3 md:grid-cols-4">
              <Stat label="Open purchase orders" value={`${a.kpis.openPos} (${money(a.kpis.openPoValue)})`} /><Stat label="Stock value" value={money(a.kpis.stockValue)} />
              <Stat label="Active work orders" value={a.kpis.wosActive} /><Stat label="Pending inspections" value={a.kpis.inspectionsPending} />
              <Stat label="Batches on hold" value={a.kpis.batchesHeld} /><Stat label="Open dispatches" value={a.kpis.dispatchesOpen} />
              <Stat label="Shipments pending" value={a.kpis.shipmentsPending} /><Stat label="Adjustments awaiting approval" value={a.kpis.adjustmentsPending} />
            </div>
            <div className="mt-4 grid gap-4 md:grid-cols-2">
              <Card title="Supplier performance"><ObjTable rows={a.supplierPerformance} /></Card>
              <Card title="Inventory ageing"><ObjTable rows={Object.entries(a.inventoryAging).map(([bucket, v]) => ({ bucket, ...v }))} /></Card>
              <Card title={`Production yield (overall ${a.productionYield.overallPct ?? '—'}%)`}><ObjTable rows={a.productionYield.bySku} empty="No completed work orders" /></Card>
              <Card title={`Order fulfilment (fill rate ${a.orderFulfilment.fillRatePct ?? '—'}%, avg ${a.orderFulfilment.avgHoursToShip ?? '—'} h to ship)`}><ObjTable rows={a.downtime.byReason} empty="No downtime" /></Card>
            </div>
          </>
        )}
      </QueryView>
    </>
  );
}

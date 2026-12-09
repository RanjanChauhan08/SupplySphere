'use client';
import { ListPage } from '@/components/ui/ListPage';
import { formatDateTime } from '@/lib/format';

interface E { id: string; action: string; entityType: string; entityId: string | null; actorRole: string | null; createdAt?: string }
export default function Audit() {
  return <ListPage<E> title="Audit trail" description="Append-only record of who changed what." path="audit" empty="No events"
    columns={[{ head: 'Action', cell: (e) => e.action }, { head: 'Entity', cell: (e) => e.entityType }, { head: 'Role', cell: (e) => e.actorRole ?? '' }, { head: 'When', cell: (e) => formatDateTime(e.createdAt) }]} />;
}

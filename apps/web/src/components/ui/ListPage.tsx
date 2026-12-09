'use client';

import type { ReactNode } from 'react';
import { PageHeader } from '@/components/layout/PageHeader';
import { DataTable, type Column } from '@/components/ui/DataTable';
import { LoadMore } from '@/components/ui/Table';
import { usePaged } from '@/lib/queries';

/** Paged list page: fetches `path` (keyset pagination), shows `columns`, optional action area. */
export function ListPage<T extends { id: string | number }>({ title, description, path, columns, empty, actions }: { title: string; description?: string; path: string; columns: Column<T>[]; empty: string; actions?: ReactNode }) {
  const q = usePaged<T>(path);
  const rows = q.data?.pages.flatMap((p) => p.data) ?? [];
  return (
    <>
      <PageHeader title={title} description={description} actions={actions} />
      <DataTable caption={title} query={{ isLoading: q.isLoading, error: q.error, data: rows }} columns={columns} rowKey={(r) => r.id} empty={empty} />
      <LoadMore hasNext={Boolean(q.hasNextPage)} fetching={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()} />
    </>
  );
}

export function ErrorLine({ error }: { error: unknown }) {
  return error ? <p role="alert" className="mt-2 rounded bg-red-50 p-2 text-sm text-red-800">{(error as Error).message}</p> : null;
}

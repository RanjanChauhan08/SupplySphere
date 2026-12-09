'use client';

import type { ReactNode } from 'react';
import { EmptyState } from './EmptyState';
import { QueryState } from './QueryState';
import { Table } from './Table';

export interface Column<T> {
  head: string;
  cell: (row: T) => ReactNode;
}

/** A loading/error/empty-aware table driven by column definitions. */
export function DataTable<T>({
  caption,
  query,
  columns,
  rowKey,
  empty,
}: {
  caption: string;
  query: { isLoading: boolean; error: unknown; data?: T[] };
  columns: Column<T>[];
  rowKey: (row: T) => string | number;
  empty: string;
}) {
  return (
    <QueryState isLoading={query.isLoading} error={query.error}>
      {query.data?.length ? (
        <Table caption={caption} head={columns.map((c) => c.head)}>
          {query.data.map((r) => (
            <tr key={rowKey(r)}>
              {columns.map((c) => (
                <td key={c.head} className="px-3 py-2 align-top">
                  {c.cell(r)}
                </td>
              ))}
            </tr>
          ))}
        </Table>
      ) : (
        <EmptyState title={empty} description="Nothing to show yet." />
      )}
    </QueryState>
  );
}

'use client';

import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { bff, newIdempotencyKey, type Paged } from './bff';
import { useReauth } from '@/components/providers/ReauthProvider';

export const useData = <T>(path: string | null, opts: { refetchInterval?: number } = {}) =>
  useQuery({ queryKey: [path], queryFn: async () => (await bff<{ data: T }>(path!)).data, enabled: Boolean(path), ...opts });

/** Keyset pagination: "Load more" fetches the next page with the cursor the API returned. */
export const usePaged = <T>(path: string) =>
  useInfiniteQuery({
    queryKey: [path, 'paged'],
    queryFn: ({ pageParam }) => bff<Paged<T>>(`${path}${path.includes('?') ? '&' : '?'}limit=25${pageParam ? `&cursor=${pageParam}` : ''}`),
    initialPageParam: '' as string,
    getNextPageParam: (last) => last.page.nextCursor ?? undefined,
  });

type Method = 'POST' | 'PATCH' | 'PUT' | 'DELETE';

/**
 * A mutation that goes through the re-authentication prompt when needed, sends an Idempotency-Key for
 * creates, and refreshes every cached query afterwards (lists and details stay consistent).
 */
export function useAction<TBody = unknown, TResult = unknown>(method: Method = 'POST', opts: { idempotent?: boolean } = {}) {
  const qc = useQueryClient();
  const reauth = useReauth();
  return useMutation({
    mutationFn: ({ path, body, ifMatch }: { path: string; body?: TBody; ifMatch?: number }) => {
      const idempotencyKey = opts.idempotent ? newIdempotencyKey() : undefined;
      return reauth(() => bff<{ data: TResult }>(path, { method, body: body ?? {}, idempotencyKey, ifMatch }));
    },
    onSettled: () => qc.invalidateQueries(),
  });
}
